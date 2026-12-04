# Field Service Management App

An offline-first field service management application designed for technicians, engineers, and field teams working in environments where connectivity cannot always be guaranteed.

The project explores production-oriented mobile and backend engineering through real-world workflows, including authentication, job management, offline persistence, synchronization, conflict resolution, push notifications, and asynchronous background processing.

**Status:** Active development

## Overview

Field service professionals frequently work outside reliable network coverage. A mobile application that depends entirely on a live API connection can interrupt important workflows and risk losing field data.

This project addresses that problem through a local-first mobile architecture backed by a REST API and a synchronization system.

The goal is to build a reliable foundation where users can access and update job information, retain local changes, and synchronize them with the backend when connectivity becomes available.

## Core Capabilities

### Authentication and Session Management

- Email and password authentication
- Google authentication
- Short-lived JWT access tokens
- Opaque refresh tokens
- Refresh-token rotation
- Session-family tracking
- Refresh-token reuse detection
- Idle and absolute session expiration
- Mobile session restoration
- Automatic token refresh with single-flight coordination

### Job Management

- Authenticated job listing and details
- Job lifecycle management
- Job status updates
- Server-side job ownership enforcement
- Version-aware updates
- Idempotent mutation handling

### Offline-First Synchronization

- Local SQLite persistence
- Durable local mutation queue
- Background synchronization
- Cursor-based server pagination
- Transactional synchronization checkpoints
- Retry handling
- Idempotency protection
- Version-aware conflict detection
- Conflict resolution

### Notification System

- Persistent notification inbox
- Unread notification counts
- Mark-one and mark-all-as-read operations
- Expo push-token registration and deactivation
- Pending device-token deactivation retries
- Foreground notification handling
- Navigation from notification interactions to relevant jobs
- Job status-change notification events
- Scheduled job reminders
- Configurable overdue detection with a grace period
- Durable notification outbox processing
- Redis and BullMQ-based background delivery
- Expo push-ticket and receipt reconciliation
- Retry handling and dead-letter queue management
- Administrative dead-letter inspection and recovery

Push notification delivery has been verified on a physical Android device.

## Technology Stack

| Area               | Technologies                             |
| ------------------ | ---------------------------------------- |
| Mobile             | React Native, Expo, TypeScript           |
| Navigation         | Expo Router                              |
| State management   | Zustand                                  |
| Local persistence  | Expo SQLite                              |
| Secure storage     | Expo SecureStore                         |
| Backend            | Node.js, Express, TypeScript             |
| Database           | MongoDB, Mongoose                        |
| Background jobs    | BullMQ                                   |
| Queue storage      | Redis                                    |
| Push notifications | Expo Notifications                       |
| Authentication     | JWT, bcryptjs, Google Identity           |
| API documentation  | OpenAPI, Swagger                         |
| Testing            | Vitest, Supertest, MongoDB Memory Server |
| Development        | Git, GitHub, Docker                      |

## Architecture

The application follows a layered architecture.

The mobile application communicates with the backend through an authenticated REST API. Local repositories provide a persistence boundary between application workflows and storage. The synchronization layer coordinates local mutations with the server.

The backend owns authentication, authorization, job persistence, synchronization endpoints, and asynchronous notification processing.

Notification processing is separated into dedicated background processes:

1. The API handles application requests and records durable notification events.
2. The dispatcher processes pending events, schedules reminders and overdue events, and enqueues notification deliveries.
3. The notification worker processes queued deliveries, communicates with Expo, and handles delivery reconciliation and failures.

See [Architecture](docs/ARCHITECTURE.md) for details.

## Repository Structure

```text
field-service-app/
├── apps/
│   ├── mobile/       # Expo / React Native application
│   └── api/          # Express REST API
│
├── docs/             # Engineering documentation
│
├── README.md
├── CHANGELOG.md
└── ...
```

## Getting Started

### Prerequisites

- Node.js 24.x
- npm
- MongoDB
- Redis
- Docker (recommended for local Redis)
- Expo development environment
- Android Studio / Android emulator or a compatible physical device

### Backend Setup

```bash
cd apps/api
npm install
```

Create an environment file based on the environment example:

```bash
cp .env.example .env
```

Configure the required environment variables. For example:

```env
PORT=5000
MONGODB_URI=mongodb://127.0.0.1:27017/field-service
JWT_SECRET=replace-with-a-secure-secret
GOOGLE_CLIENT_ID=your-google-client-id
REDIS_URL=redis://127.0.0.1:6380
JOB_OVERDUE_GRACE_MINUTES=30
```

Use the actual environment-variable names defined by the current application configuration. Never commit real secrets.

MongoDB and Redis must be running before starting the backend processes.

### Start the Backend Processes

Run each process in a separate terminal from `apps/api`.

**1. HTTP API**

```bash
npm run dev
```

**2. Notification dispatcher**

```bash
npm run dispatcher:dev
```

**3. Notification worker**

```bash
npm run notification:worker:dev
```

The dispatcher and worker are independent of the HTTP API process. Both require access to MongoDB and Redis.

The health endpoint is available at:

```text
GET http://localhost:5000/health
```

### Mobile Setup

```bash
cd apps/mobile
npm install
```

Configure the mobile environment:

```env
EXPO_PUBLIC_API_URL=http://YOUR_LOCAL_NETWORK_IP:5000
EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=your-google-web-client-id
```

For a physical device, use the computer's LAN IP address rather than `localhost`.

Start Expo:

```bash
npx expo start
```

See [Development Guide](docs/DEVELOPMENT.md) for environment and runtime details.

## Testing

Backend:

```bash
cd apps/api
npx tsc --noEmit
npx vitest run
```

Mobile:

```bash
cd apps/mobile
npx tsc --noEmit
```

See [Testing Guide](docs/TESTING.md) for test strategy and additional verification scenarios.

## Engineering Focus

This project emphasizes more than CRUD implementation.

Key engineering concerns include:

- Offline data consistency
- Reliable synchronization
- Idempotent distributed mutations
- Concurrent update handling
- Authentication session security
- Durable event processing
- Asynchronous background job processing
- Push notification delivery and reconciliation
- Retry and failure recovery
- Dead-letter queue management
- Clear separation of responsibilities
- Automated testing and maintainability

## Project Status

The project is actively evolving.

Implemented foundations include authentication, job management, local persistence, synchronization, conflict handling, and the mobile and backend notification workflows.

Push notification delivery has been verified on a physical Android device. Further development can focus on expanding field-device capabilities, operational observability, and additional production-readiness improvements.

For current implementation status, see:

- [Project State](PROJECT_STATE.md)
- [Current Milestone](CURRENT_MILESTONE.md)
- [Roadmap](docs/ROADMAP.md)

## License

No license has been specified yet. All rights remain with the repository owner unless a license is added.
