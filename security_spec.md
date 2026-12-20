# Kestrel Firestore Security Specification

## Data Invariants
1. Every document under `/users/{userId}` belongs strictly to the authenticated user whose `request.auth.uid == userId`.
2. Listing `/users` is strictly denied to prevent PII enumeration.
3. Every `Thread` under `/users/{userId}/threads/{threadId}` has `ownerId == userId` and `id == threadId`.
4. Every `Message` under `/users/{userId}/threads/{threadId}/messages/{messageId}` can only be created or accessed if its parent `Thread` exists (Master Gate), `ownerId == userId`, `threadId == path threadId`, and `id == messageId`.
5. No unknown shadow fields may be written on create or update.
6. Immutable ownership and identity fields (`uid`, `id`, `ownerId`, `threadId`, `createdAt`, `role`) cannot be modified on update.
7. Timestamps (`createdAt`, `updatedAt`) are strictly enforced via `request.time`.

## Dirty Dozen Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated read** of `/users/alice/threads`.
2. **Cross-account thread read**: Bob reads `/users/alice/threads/t1`.
3. **Cross-account message write**: Bob writes `/users/alice/threads/t1/messages/m1`.
4. **PII enumeration**: Bob calls `list` on `/users`.
5. **Owner spoofing on create**: Bob creates `/users/bob/threads/t1` with `ownerId: "alice"`.
6. **Shadow field on profile**: Alice creates `/users/alice` with extra `isAdmin: true`.
7. **Shadow field on thread update**: Alice updates thread with extra `role: "superadmin"`.
8. **ID poisoning**: Alice creates thread with ID exceeding 128 chars or containing `$` / spaces.
9. **Oversized message / title**: Alice sets thread `title` > 120 chars or `text` > 500,000 chars.
10. **Immutable field mutation**: Alice updates `createdAt` or `ownerId` on an existing thread.
11. **Forged client timestamp**: Alice creates a thread with `createdAt: "2020-01-01T00:00:00Z"` instead of `request.time`.
12. **Orphaned message write**: Alice writes a message under a non-existent `threadId` bypassing the Master Gate.
