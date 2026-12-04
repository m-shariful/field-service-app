# Testing Strategy

## 1. Objectives

Testing focuses on correctness, reliability, and recovery behavior.

The most important workflows are:

- Authentication
- Session lifecycle
- Job authorization
- Job mutation
- Offline persistence
- Synchronization
- Conflict handling
- Notification processing
- Push notification delivery

The project uses automated tests alongside runtime verification to validate important application workflows.

## 2. Backend Testing Stack

- Vitest
- Supertest
- MongoDB Memory Server
- TypeScript

The API test suite exercises HTTP endpoints and service-level behavior.

Integration tests involving Redis and MongoDB validate background notification processing and delivery infrastructure.

## 3. Running Tests

Run commands from `apps/api` unless otherwise specified.

Type checking:

```bash
npx tsc --noEmit
```

Complete test suite:

```bash
npx vitest run
```

Single test file:

```bash
npx vitest run path/to/test-file.test.ts
```

Watch mode:

```bash
npx vitest
```

## 4. Authentication Test Coverage

Important scenarios:

- Successful registration
- Duplicate account registration
- Valid login
- Invalid credentials
- Google ID-token validation
- Account-link-required behavior
- Access-token authentication
- Expired access token
- Successful refresh
- Refresh-token rotation
- Refresh-token reuse detection
- Session-family revocation
- Idle timeout
- Absolute timeout
- Logout revocation
- User deletion and session invalidation

## 5. Job API Test Coverage

Important scenarios:

- Authenticated job listing
- Job detail retrieval
- Unauthorized access
- Cross-user access prevention
- Valid status transition
- Invalid status transition
- Stale version rejection
- Duplicate idempotency key
- Retry of an existing mutation
- Job deletion and synchronization behavior
- Durable notification event creation during successful status changes
- No notification event for rejected or unchanged status updates

## 6. Offline Synchronization Test Coverage

Important scenarios:

- Persist a local job
- Persist a local mutation
- Preserve pending mutations after restart
- Retry a failed mutation
- Prevent duplicate mutation application
- Pull cursor-paginated server changes
- Commit page data and cursor transactionally
- Preserve cursor after failed persistence
- Detect version conflicts
- Resolve conflicts
- Preserve remaining mutations after acknowledgement
- Recover synchronization after connectivity returns

## 7. Notification Test Coverage

Notification tests cover persistence, event processing, scheduling, dispatch, delivery, and recovery.

### 7.1 Notification API and Device Registration

Important scenarios:

- Create notification
- Retrieve a user's notifications
- Prevent cross-user notification access
- Retrieve unread count
- Mark one notification as read
- Mark all notifications as read
- Register a device token
- Deactivate a device token
- Prevent duplicate notification creation

### 7.2 Job Notification Events

Important scenarios:

- Record a job status-change event
- Process pending job notification events
- Create the corresponding notification
- Acknowledge an event after successful notification creation
- Avoid processing already acknowledged events
- Prevent duplicate notification creation during retries
- Preserve event-processing safety when a process fails before acknowledgement

### 7.3 Reminder Scheduling

Important scenarios:

- Schedule the first reminder within its configured window
- Schedule the second reminder within its configured window
- Select only the appropriate reminder when both windows overlap
- Avoid duplicate reminders
- Avoid scheduling reminders for ineligible jobs
- Handle rescheduled jobs without duplicating previous reminder notifications

### 7.4 Overdue Detection

Important scenarios:

- Respect the configured overdue grace period
- Avoid overdue events before the grace period expires
- Create an overdue event after the grace period
- Avoid duplicate overdue events on subsequent dispatcher runs
- Exclude completed jobs
- Exclude deleted jobs
- Avoid creating an overdue event for a job that was rescheduled before the conditional update

### 7.5 Queue Dispatch and Worker Processing

Important scenarios:

- Claim a pending notification
- Prevent concurrent dispatcher claims
- Recover expired dispatcher leases
- Enqueue notifications for background processing
- Process a queued notification
- Prevent concurrent worker processing
- Recover expired worker leases
- Handle retryable delivery failures
- Handle terminal delivery failures
- Reconcile Expo push tickets and receipts
- Record dead-lettered notifications
- Inspect and recover dead-lettered notifications

### 7.6 Runtime Push Notification Verification

Automated tests do not replace verification against the actual push provider and device.

Runtime verification should include:

- Registering a physical device's Expo push token
- Sending a notification through the backend delivery workflow
- Confirming that the device receives the push notification
- Verifying foreground notification behavior
- Verifying notification interaction and navigation to the relevant job
- Checking delivery and receipt processing
- Checking failure and retry behavior

Physical-device push notification delivery has been verified as part of the project.

## 8. Mobile Testing

Type checking:

```bash
cd apps/mobile
npx tsc --noEmit
```

Feature-level runtime verification should include:

- Authentication restoration
- Login and logout
- Job list and details
- Offline reads
- Local mutation persistence
- Sync after connectivity restoration
- Conflict resolution
- Notification permission handling
- Device-token registration
- Notification inbox
- Unread count and read-state updates
- Foreground notification handling
- Navigation from notification to job
- Pending device-token deactivation retries

## 9. Reliability Testing

Beyond happy paths, test interruption and recovery:

- Terminate the app during synchronization.
- Restart after a locally persisted mutation.
- Simulate network failure after request submission.
- Retry a request with the same idempotency key.
- Update the same job from multiple devices.
- Stop a background worker during processing.
- Restart the worker and verify lease recovery.
- Make Redis temporarily unavailable.
- Restart the dispatcher and verify pending event processing.
- Retry notification delivery after a transient failure.
- Verify deduplication after an interrupted processing attempt.

## 10. Test Execution Principles

- Run targeted tests during implementation.
- Run the full backend suite before merging major backend changes.
- Run type checking after cohesive implementation chunks.
- Verify critical workflows at runtime.
- Test background-process behavior independently from the HTTP API.
- Verify push delivery on a real device when changing provider integration.
- Do not mark a feature complete based only on compilation.
- Document unverified behavior honestly.
