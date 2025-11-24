import dotenv from 'dotenv';
import mqtt from 'mqtt';
import axios from 'axios';

interface Appliance {
    id: string;
    type: string;
    nickname: string;
    model?: { // Model is optional, often not present directly for ECHONET Lite appliances
        name: string;
    };
    device?: unknown; // Device object is present, can be 'unknown' for now
    properties: EchonetLiteProperty[]; // This is the crucial change
}

interface EchonetLiteProperty {
    epc: string; // Changed from number to string as per API response
    val: string;
    updated_at: string; // Added updated_at as it's present in the API response
}

interface EchonetLiteDeviceData {
    echonetlite_properties: EchonetLiteProperty[];
}



interface EnergyData {
    timestamp: string;
    instantaneousConsumption: number | null; // W
    instantaneousSupply: number | null;         // W
    cumulativeConsumption: number | null;     // kWh
    cumulativeSupply: number | null;               // kWh
}

interface SolarPowerData {
    timestamp: string;
    instantaneousGeneration: number | null; // W
    cumulativeGeneration: number | null; // kWh
}

interface StorageBatteryData {
    timestamp: string;
    instantaneousCharge: number | null; // W
    instantaneousDischarge: number | null; // W
    cumulativeCharge: number | null; // kWh
    cumulativeDischarge: number | null; // kWh
    remainingCapacityPercent: number | null; // %
}

// Load environment variables from .env file
dotenv.config({ override: true });

const NATURE_API_TOKEN = process.env.NATURE_API_TOKEN;
const MQTT_BROKER_URL = process.env.MQTT_BROKER_URL;
const MQTT_USERNAME = process.env.MQTT_USERNAME;
const MQTT_PASSWORD = process.env.MQTT_PASSWORD;
const FETCH_INTERVAL_SECONDS = parseInt(process.env.FETCH_INTERVAL_SECONDS || '20', 10);
const LOG_LEVELS: { [key: string]: number } = {
    'error': 0,
    'warn': 1,
    'info': 2,
    'debug': 3,
};

const CURRENT_LOG_LEVEL_STRING = (process.env.LOG_LEVEL || 'info').toLowerCase();
const CURRENT_LOG_LEVEL = LOG_LEVELS[CURRENT_LOG_LEVEL_STRING] ?? LOG_LEVELS['info'];

// Basic logger for console output
const logger = {
    error: (...args: unknown[]) => { if (CURRENT_LOG_LEVEL >= LOG_LEVELS['error']) console.error('[ERROR]', ...args); },
    warn: (...args: unknown[]) => { if (CURRENT_LOG_LEVEL >= LOG_LEVELS['warn']) console.warn('[WARN]', ...args); },
    info: (...args: unknown[]) => { if (CURRENT_LOG_LEVEL >= LOG_LEVELS['info']) console.info('[INFO]', ...args); },
    debug: (...args: unknown[]) => { if (CURRENT_LOG_LEVEL >= LOG_LEVELS['debug']) console.debug('[DEBUG]', ...args); },
};

if (!NATURE_API_TOKEN || !MQTT_BROKER_URL) {
    logger.error('Missing required environment variables: NATURE_API_TOKEN and/or MQTT_BROKER_URL.');
    process.exit(1);
}

logger.info('Nature Home Integration service starting...');
logger.info(`MQTT Broker: ${MQTT_BROKER_URL}`);
logger.info(`Fetch Interval: ${FETCH_INTERVAL_SECONDS} seconds`);

const mqttClient = mqtt.connect(MQTT_BROKER_URL, {
    username: MQTT_USERNAME,
    password: MQTT_PASSWORD,
    clientId: `nature_home_integration_${Math.random().toString(16).substr(2, 8)}`,
});

mqttClient.on('connect', () => {
    logger.info('Connected to MQTT broker.');
    // Start fetching data after successful connection
    setInterval(fetchAndPublishData, FETCH_INTERVAL_SECONDS * 1000);
});

mqttClient.on('error', (err) => {
    logger.error('MQTT error:', err);
    logger.error('Closing MQTT client due to error.');
    mqttClient.end();
});

mqttClient.on('offline', () => {
    logger.warn('MQTT client went offline.');
});

mqttClient.on('reconnect', () => {
    logger.info('MQTT client reconnected.');
});

mqttClient.on('close', () => {
    logger.warn('MQTT client connection closed.');
});

async function fetchNatureData(): Promise<Appliance[] | null> {
    logger.debug('Fetching ECHONET Lite data from Nature API...');
    try {
        interface ApiResponseWrapper {
            appliances: Appliance[];
        }
        const response = await axios.get<ApiResponseWrapper>('https://api.nature.global/1/echonetlite/appliances', {
            headers: {
                'Authorization': `Bearer ${NATURE_API_TOKEN}`,
                'X-Requested-With': 'NatureHomeIntegration',
            },
        });

        logger.debug('Raw ECHONET Lite appliances data:', JSON.stringify(response.data, null, 2));
        return response.data.appliances;

    } catch (error: unknown) {
        if (axios.isAxiosError(error)) {
            logger.error('Nature API request failed for echonetlite/appliances:', error.message);
            if (error.response) {
                logger.error('Nature API response status:', error.response.status);
                logger.error('Nature API response data:', error.response.data);
            }
        } else {
            logger.error('An unexpected error occurred while fetching ECHONET Lite data:', error);
        }
        return null;
    }
}

function calculateEnergyData(rawSmartMeterData: EchonetLiteDeviceData): EnergyData | null {
    const { echonetlite_properties } = rawSmartMeterData;

    if (!echonetlite_properties || echonetlite_properties.length === 0) {
        logger.warn('No ECHONET Lite properties found in smart meter data.');
        return null;
    }

    // Mappings based on Nature developer documentation for smart meters
    const cumulativeConsumptionProperty = echonetlite_properties.find((prop) => prop.epc === 'e0');
    const cumulativeSupplyProperty = echonetlite_properties.find((prop) => prop.epc === 'e3');
    const instantaneousPowerProperty = echonetlite_properties.find((prop) => prop.epc === 'e7');
    const unitProperty = echonetlite_properties.find((prop) => prop.epc === 'e1');
    const coefficientProperty = echonetlite_properties.find((prop) => prop.epc === 'd3');

    // 1. Get coefficient
    const coefficient = coefficientProperty ? parseInt(coefficientProperty.val, 16) : 1;

    // 2. Get unit multiplier from EPC 'e1'
    let unitMultiplier = 1; // Default to 1 kWh
    if (unitProperty && unitProperty.val) {
        const unitVal = parseInt(unitProperty.val, 16);
        switch (unitVal) {
            case 0x00: unitMultiplier = 1; break;       // 1 kWh
            case 0x01: unitMultiplier = 0.1; break;      // 0.1 kWh
            case 0x02: unitMultiplier = 0.01; break;     // 0.01 kWh
            case 0x03: unitMultiplier = 0.001; break;    // 0.001 kWh
            case 0x04: unitMultiplier = 0.0001; break;   // 0.0001 kWh
            case 0x0A: unitMultiplier = 10; break;       // 10 kWh
            case 0x0B: unitMultiplier = 100; break;      // 100 kWh
            case 0x0C: unitMultiplier = 1000; break;     // 1000 kWh
            case 0x0D: unitMultiplier = 10000; break;    // 10000 kWh
            default:
                logger.warn(`Unknown unit value ${unitProperty.val} from EPC 'e1'. Defaulting to 1 kWh.`);
                unitMultiplier = 1;
                break;
        }
    }

    // 3. Calculate Cumulative values in kWh
    let cumulativeConsumption: number | null = null;
    if (cumulativeConsumptionProperty && cumulativeConsumptionProperty.val) {
        const rawValue = parseInt(cumulativeConsumptionProperty.val, 16);
        if (!isNaN(rawValue)) {
            cumulativeConsumption = rawValue * coefficient * unitMultiplier;
        }
    }

    let cumulativeSupply: number | null = null;
    if (cumulativeSupplyProperty && cumulativeSupplyProperty.val) {
        const rawValue = parseInt(cumulativeSupplyProperty.val, 16);
        if (!isNaN(rawValue)) {
            cumulativeSupply = rawValue * coefficient * unitMultiplier;
        }
    }

    // 4. Calculate Instantaneous Power in Watts from EPC 'e7'
    let instantaneousConsumption: number | null = null;
    let instantaneousSupply: number | null = null;
    if (instantaneousPowerProperty?.val) {
        const val = parseInt(instantaneousPowerProperty.val, 16);
        // Interpret as signed 32-bit integer for instantaneous power
        const signedVal = (val > 0x7FFFFFFF) ? val - 0x100000000 : val;
        if (signedVal >= 0) {
            instantaneousConsumption = signedVal;
            instantaneousSupply = 0;
        } else {
            instantaneousConsumption = 0;
            instantaneousSupply = Math.abs(signedVal);
        }
    }


    const energyData: EnergyData = {
        timestamp: new Date().toISOString(),
        instantaneousConsumption,
        instantaneousSupply,
        cumulativeConsumption,
        cumulativeSupply,
    };

    logger.debug('Calculated energy data:', energyData);
    return energyData;
}

function calculateSolarPowerData(rawSolarPowerData: EchonetLiteDeviceData): SolarPowerData | null {
    const { echonetlite_properties } = rawSolarPowerData;

    if (!echonetlite_properties || echonetlite_properties.length === 0) {
        logger.warn('No ECHONET Lite properties found in solar power data.');
        return null;
    }

    const instantaneousGenerationProperty = echonetlite_properties.find((prop) => prop.epc === 'e0');
    const cumulativeGenerationProperty = echonetlite_properties.find((prop) => prop.epc === 'e1');
    
    // Per the spec, the coefficient would be 'c4', but it's not provided by the API. Assuming 1.
    const coefficient = 1;

    let instantaneousGeneration: number | null = null;
    if (instantaneousGenerationProperty?.val) {
        instantaneousGeneration = parseInt(instantaneousGenerationProperty.val, 16);
    }

    let cumulativeGeneration: number | null = null;
    if (cumulativeGenerationProperty?.val) {
        const hexValue = parseInt(cumulativeGenerationProperty.val, 16);
        if (!isNaN(hexValue)) {
            // Assuming the value from API is in Wh, convert to kWh for Home Assistant
            cumulativeGeneration = (hexValue * coefficient) / 1000;
        } else {
            logger.warn(`Could not parse solar cumulative generation value: ${cumulativeGenerationProperty.val}`);
        }
    }

    const solarData: SolarPowerData = {
        timestamp: new Date().toISOString(),
        instantaneousGeneration,
        cumulativeGeneration,
    };

    logger.debug('Calculated solar power data:', solarData);
    return solarData;
}

function calculateStorageBatteryData(rawBatteryData: EchonetLiteDeviceData): StorageBatteryData | null {
    const { echonetlite_properties } = rawBatteryData;

    if (!echonetlite_properties || echonetlite_properties.length === 0) {
        logger.warn('No ECHONET Lite properties found in storage battery data.');
        return null;
    }

    // Correct EPC mapping based on ECHONET Lite Storage Battery Specification
    const instantaneousEnergyProperty = echonetlite_properties.find((prop) => prop.epc === 'd3'); // Measured instantaneous charge/discharge power (W)
    const cumulativeChargeProperty = echonetlite_properties.find((prop) => prop.epc === 'a8');    // AC Measured Cumulative Charge Electric Energy (Wh)
    const cumulativeDischargeProperty = echonetlite_properties.find((prop) => prop.epc === 'a9'); // AC Measured Cumulative Discharge Electric Energy (Wh)
    const remainingCapacityProperty = echonetlite_properties.find((prop) => prop.epc === 'e4');     // Remaining stored electricity 3 (%)

    // The 'd3' property is instantaneous power, not a coefficient. Coefficient is assumed to be 1.
    const coefficient = 1;

    let instantaneousCharge: number | null = null;
    let instantaneousDischarge: number | null = null;
    if (instantaneousEnergyProperty?.val) {
        const val = parseInt(instantaneousEnergyProperty.val, 16);
        // Interpret as signed 32-bit integer
        const signedVal = (val > 0x7FFFFFFF) ? val - 0x100000000 : val;
        if (signedVal >= 0) {
            instantaneousCharge = signedVal;
            instantaneousDischarge = 0;
        } else {
            instantaneousCharge = 0;
            instantaneousDischarge = Math.abs(signedVal);
        }
    }

    const parseCumulativeValue = (property: EchonetLiteProperty | undefined): number | null => {
        if (property && property.val) {
            const hexValue = parseInt(property.val, 16);
            if (!isNaN(hexValue)) {
                // Assuming the value from API is in Wh, convert to kWh for Home Assistant
                return (hexValue * coefficient) / 1000;
            }
            logger.warn(`Could not parse battery cumulative value: ${property.val}`);
        }
        return null;
    };

    const cumulativeCharge = parseCumulativeValue(cumulativeChargeProperty);
    const cumulativeDischarge = parseCumulativeValue(cumulativeDischargeProperty);

    let remainingCapacityPercent: number | null = null;
    if (remainingCapacityProperty?.val) {
        // This value is a direct percentage
        remainingCapacityPercent = parseInt(remainingCapacityProperty.val, 16);
    }

    const batteryData: StorageBatteryData = {
        timestamp: new Date().toISOString(),
        instantaneousCharge,
        instantaneousDischarge,
        cumulativeCharge,
        cumulativeDischarge,
        remainingCapacityPercent,
    };

    logger.debug('Calculated storage battery data:', batteryData);
    return batteryData;
}


const publishSensor = (
    deviceId: string,
    deviceName: string,
    modelName: string,
    timestamp: string,
    sensorType: string,
    unit: string,
    deviceClass: string | null,
    stateClass: string,
    value: number | null,
    icon: string,
    extraConfig?: Record<string, unknown>
) => {
    logger.debug(`Attempting to publish sensor: ${sensorType} for device: ${deviceName}`);
    if (value === null || isNaN(value)) {
        logger.debug(`Skipping publishing ${sensorType} for ${deviceName} as value is null or NaN.`);
        return;
    }

    const sensorId = `${deviceId}_${sensorType}`;
    const topicConfig = `homeassistant/sensor/${sensorId}/config`;
    const topicState = `homeassistant/sensor/${sensorId}/state`;

    const configPayload: Record<string, unknown> = {
        name: `${deviceName} ${sensorType.replace(/_/g, ' ')}`,
        unique_id: sensorId,
        state_topic: topicState,
        unit_of_measurement: unit,
        state_class: stateClass,
        value_template: `{{ value_json.value }}`,
        icon: icon,
        device: {
            identifiers: [deviceId],
            name: deviceName,
            manufacturer: 'Nature',
            model: modelName,
        },
        ...extraConfig,
    };

    if (deviceClass) {
        configPayload.device_class = deviceClass as string;
    }

    mqttClient.publish(topicConfig, JSON.stringify(configPayload), { retain: true }, (err) => {
        if (err) logger.error(`Failed to publish config for ${sensorType}:`, err);
        else logger.debug(`Published config for ${sensorType}`);
    });

    mqttClient.publish(topicState, JSON.stringify({ value: value, timestamp: timestamp }), { retain: false }, (err) => {
        if (err) logger.error(`Failed to publish state for ${sensorType}:`, err);
        else logger.debug(`Published state for ${sensorType}: ${value} ${unit}`);
    });
};


function publishSmartMeterData(appliance: Appliance, energyData: EnergyData) {
    const deviceId = `nature_remo_${appliance.id.replace(/-/g, '_')}`;
    const deviceName = appliance.nickname || 'Nature Remo Smart Meter';
    const modelName = appliance.model?.name || 'Remo E Smart Meter';

    publishSensor(deviceId, deviceName, modelName, energyData.timestamp, 'instantaneous_consumption', 'W', 'power', 'measurement', energyData.instantaneousConsumption, 'mdi:power-plug');
    publishSensor(deviceId, deviceName, modelName, energyData.timestamp, 'instantaneous_supply', 'W', 'power', 'measurement', energyData.instantaneousSupply, 'mdi:solar-panel');
    publishSensor(deviceId, deviceName, modelName, energyData.timestamp, 'cumulative_consumption', 'kWh', 'energy', 'total_increasing', energyData.cumulativeConsumption, 'mdi:lightning-bolt', { last_reset_topic: `homeassistant/sensor/${deviceId}_cumulative_consumption/config` });
    publishSensor(deviceId, deviceName, modelName, energyData.timestamp, 'cumulative_supply', 'kWh', 'energy', 'total_increasing', energyData.cumulativeSupply, 'mdi:transmission-tower', { last_reset_topic: `homeassistant/sensor/${deviceId}_cumulative_supply/config` });
}

function publishSolarPowerData(appliance: Appliance, solarData: SolarPowerData) {
    const deviceId = `nature_remo_${appliance.id.replace(/-/g, '_')}`;
    const deviceName = appliance.nickname || 'Nature Remo Solar Power';
    const modelName = appliance.model?.name || 'Remo E Solar Power';

    publishSensor(deviceId, deviceName, modelName, solarData.timestamp, 'instantaneous_generation', 'W', 'power', 'measurement', solarData.instantaneousGeneration, 'mdi:solar-power');
    publishSensor(deviceId, deviceName, modelName, solarData.timestamp, 'cumulative_generation', 'kWh', 'energy', 'total_increasing', solarData.cumulativeGeneration, 'mdi:solar-power-variant', { last_reset_topic: `homeassistant/sensor/${deviceId}_cumulative_generation/config` });
}

function publishStorageBatteryData(appliance: Appliance, batteryData: StorageBatteryData) {
    const deviceId = `nature_remo_${appliance.id.replace(/-/g, '_')}`;
    const deviceName = appliance.nickname || 'Nature Remo Storage Battery';
    const modelName = appliance.model?.name || 'Remo E Storage Battery';

    publishSensor(deviceId, deviceName, modelName, batteryData.timestamp, 'instantaneous_charge', 'W', 'power', 'measurement', batteryData.instantaneousCharge, 'mdi:battery-arrow-up');
    publishSensor(deviceId, deviceName, modelName, batteryData.timestamp, 'instantaneous_discharge', 'W', 'power', 'measurement', batteryData.instantaneousDischarge, 'mdi:battery-arrow-down');
    publishSensor(deviceId, deviceName, modelName, batteryData.timestamp, 'cumulative_charge', 'kWh', 'energy', 'total_increasing', batteryData.cumulativeCharge, 'mdi:battery-plus-variant', { last_reset_topic: `homeassistant/sensor/${deviceId}_cumulative_charge/config` });
    publishSensor(deviceId, deviceName, modelName, batteryData.timestamp, 'cumulative_discharge', 'kWh', 'energy', 'total_increasing', batteryData.cumulativeDischarge, 'mdi:battery-minus-variant', { last_reset_topic: `homeassistant/sensor/${deviceId}_cumulative_discharge/config` });
    publishSensor(deviceId, deviceName, modelName, batteryData.timestamp, 'remaining_capacity', '%', 'battery', 'measurement', batteryData.remainingCapacityPercent, 'mdi:battery-heart-variant');
}


async function fetchAndPublishData() {
    const appliances = await fetchNatureData();
    if (appliances) {
        for (const appliance of appliances) {
            // Create an object that matches EchonetLiteDeviceData interface
            const echonetDataWrapper: EchonetLiteDeviceData = {
                echonetlite_properties: appliance.properties
            };

            switch (appliance.type) {
                case 'EL_SMART_METER': {
                    const energyData = calculateEnergyData(echonetDataWrapper);
                    if (energyData) {
                        publishSmartMeterData(appliance, energyData);
                    }
                    break;
                }
                case 'EL_SOLAR_POWER': {
                    const solarData = calculateSolarPowerData(echonetDataWrapper);
                    if (solarData) {
                        publishSolarPowerData(appliance, solarData);
                    }
                    break;
                }
                case 'EL_STORAGE_BATTERY': {
                    const batteryData = calculateStorageBatteryData(echonetDataWrapper);
                    if (batteryData) {
                        publishStorageBatteryData(appliance, batteryData);
                    }
                    break;
                }
            }
        }
    }
}

// Initial fetch and publish immediately after connection
// (The setInterval is started in the 'connect' event handler)

// --- Keep process alive and handle graceful shutdown ---

// This will catch any unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

function gracefulShutdown(signal: string) {
    logger.info(`Received ${signal}. Shutting down gracefully...`);
    mqttClient.end(true, () => {
        logger.info('MQTT client disconnected.');
        process.exit(0);
    });
}

// Listen for termination signals
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

logger.info('Service is running and waiting for events. Press Ctrl+C to exit.');
logger.info('Setting up keep-alive mechanism.');

// This is an alternative way to keep the process alive.
setInterval(() => {
    // This function does nothing, but it keeps the event loop alive.
    logger.debug('Keep-alive interval...');
}, 1000 * 60 * 60); // An hour