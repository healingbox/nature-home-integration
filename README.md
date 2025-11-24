# Nature ECHONET Lite to Home Assistant Integration

This project provides a standalone service to fetch smart meter data (electricity usage and grid supply) from the Nature Cloud API and publish it to Home Assistant via MQTT. It is designed to run in a Docker container on the same local network as a Home Assistant instance.

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
  - [Data Flow](#data-flow)
  - [Communication Method](#communication-method)
- [Technology Stack](#technology-stack)
- [Configuration](#configuration)
- [Setup and Deployment](#setup-and-deployment)
- [API Rate Limiting](#api-rate-limiting)

## Features

- Fetches ECHONET Lite smart meter data from the Nature Cloud API.
- Calculates cumulative energy consumption and grid supply values.
- Publishes data to Home Assistant using the MQTT discovery protocol for seamless integration.
- Packaged as a lightweight, standalone Docker container.
- Configurable via environment variables.

## Architecture

### Data Flow

The service follows a simple, robust data pipeline:

1.  **Fetch**: Periodically calls the Nature Cloud API to get the latest smart meter properties.
2.  **Calculate**: Processes the raw data to calculate meaningful energy metrics, such as instantaneous power and cumulative consumption/supply, based on [Nature's official calculation guide](https://developer.nature.global/docs/how-to-calculate-energy-data-from-smart-meter-values/).
3.  **Publish**: Publishes the calculated data to an MQTT broker.
4.  **Discover & Display**: A Home Assistant instance, connected to the same MQTT broker, will automatically discover and display the energy sensors.

```
+---------------------+      +----------------------+      +----------------+      +---------------------+
| Nature Cloud API    |----->| This Service         |----->|  MQTT Broker   |<-----|  Home Assistant     |
| (ECHONET Lite Data) |      | (Docker Container)   |      | (e.g., Mosquitto)|      | (with MQTT         |
+---------------------+      +----------------------+      +----------------+      |   Integration)      |
                                                                                    +---------------------+
```

### Communication Method

**MQTT** is the chosen communication protocol for sending data to Home Assistant.

-   **Long-term Maintainability**: MQTT decouples this service from Home Assistant. The service only needs to know the address of the MQTT broker, not the Home Assistant instance. This prevents breaking changes if the Home Assistant API evolves.
-   **Reliability**: It provides better resilience. If Home Assistant is temporarily offline, this service can continue publishing, and the data will be delivered once Home Assistant reconnects.
-   **Standardization**: MQTT is the de-facto standard for IoT messaging, and Home Assistant's implementation, particularly the auto-discovery feature, makes new device integration effortless.

## Technology Stack

-   **Language**: TypeScript (latest standard)
-   **Runtime**: Node.js
-   **Build**: TypeScript Compiler (`tsc`) to produce modern JavaScript.
-   **Deployment**: Docker

## Configuration

The service is configured using environment variables. You will need to create a `.env` file in the project root.

| Variable                 | Description                                                                                                | Example                                    |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `NATURE_API_TOKEN`       | Your personal access token for the Nature Cloud API.                                                       | `_aBcDeFgHiJkLmNoPqRsTuVwXyZ_`             |
| `MQTT_BROKER_URL`        | The URL of your MQTT broker.                                                                               | `mqtt://192.168.1.100:1883`                |
| `MQTT_USERNAME`          | (Optional) The username for your MQTT broker.                                                              | `mqtt_user`                                |
| `MQTT_PASSWORD`          | (Optional) The password for your MQTT broker.                                                              | `supersecret`                              |
| `FETCH_INTERVAL_SECONDS` | The interval in seconds to fetch data from the Nature API. Must respect the rate limit. Defaults to `20`. | `30`                                       |
| `LOG_LEVEL`              | The level of logging to display.                                                                           | `info`                                     |

## Setup and Deployment

The application is designed to be deployed as a Docker container.

1.  **Prerequisites**:
    -   Docker and Docker Compose are installed.
    -   You have an MQTT Broker running (e.g., the Mosquitto add-on in Home Assistant).
    -   You have your Nature API Token.

2.  **Configuration**:
    -   Clone the repository.
    -   Create a file named `.env` in the project root.
    -   Copy the contents of `.env.example` into your new `.env` file and fill in the values.

3.  **Running the Service**:
    -   From the project root, run the following command:
        ```bash
        docker-compose up --build -d
        ```

4.  **Home Assistant Integration**:
    -   Ensure your Home Assistant instance has the MQTT integration installed and configured to connect to your broker.
    -   Once the service starts, new sensor entities for your smart meter should automatically appear in Home Assistant under the "MQTT" integration.

## API Rate Limiting

The Nature Cloud API enforces a rate limit of **30 requests per 5 minutes**.

This service respects the rate limit by using a configurable fetch interval (`FETCH_INTERVAL_SECONDS`). The default interval is **20 seconds**, which results in 15 requests over 5 minutes, well within the limit. It is not recommended to set this value below `11` seconds to ensure the limit is not breached.
