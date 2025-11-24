# Dockerfile

# Stage 1: Build the TypeScript application
FROM node:24-alpine AS build

WORKDIR /app

# Copy package.json and package-lock.json (if available)
COPY package*.json ./

# Install dependencies
RUN npm install

# Copy source code
COPY . .

# Build the TypeScript code
RUN npm run build

# Stage 2: Run the application
FROM node:24-alpine

WORKDIR /app

# Copy package.json and package-lock.json from build stage
COPY --from=build /app/package*.json ./

# Install only production dependencies
RUN npm install --only=production

# Copy built JavaScript files from build stage
COPY --from=build /app/dist ./dist

# Copy .env.example for reference (DO NOT copy .env directly for security reasons)
COPY .env.example ./.env.example

# Expose any necessary ports (MQTT typically does not expose HTTP ports for this service)
# EXPOSE 3000

# Command to run the application
CMD [ "npm", "start" ]
