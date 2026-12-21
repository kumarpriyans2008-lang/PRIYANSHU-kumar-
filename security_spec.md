# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Strict Ownership Isolation**: Every user document, folder, file, and annotation under `/users/{userId}` can only be read, queried, created, updated, or deleted by the verified authenticated user whose `request.auth.uid == userId`.
2. **Email Verification Gate**: All operations require `request.auth != null && request.auth.token.email_verified == true`.
3. **Selective Access Master Gate**: Annotations under `/users/{userId}/files/{fileId}/annotations/{annotationId}` cannot be created or updated unless the parent `/users/{userId}/files/{fileId}` document exists, belongs to `userId`, and has `accessGranted == true`.
4. **Immutable Ownership & Timestamps**: `ownerId`, `uid`, `id`, `fileId`, and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time` on write.
5. **Strict Key & Size Enforcement**: Every entity enforces `hasAll` and `hasOnly` on keys, ID regex `^[a-zA-Z0-9_\-]+$`, bounded `.size()` on strings and lists (`tags <= 10`, `points <= 500`, `rects <= 50`).

## 2. The "Dirty Dozen" Attack Payloads
1. **Cross-Tenant Read/Write**: User B attempts `get`/`create` on `/users/userA/files/file1`. -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: User with `email_verified: false` creates a folder. -> `PERMISSION_DENIED`.
3. **Shadow Field Injection**: Create `NoteFile` with extra `"isAdmin": true` key. -> `PERMISSION_DENIED`.
4. **Owner Spoofing**: Create `Folder` under `/users/userA/folders/f1` with `ownerId: "userB"`. -> `PERMISSION_DENIED`.
5. **ID Poisoning**: Create `Folder` with `folderId` = 200-char string or invalid slashes. -> `PERMISSION_DENIED`.
6. **Client Timestamp Forgery**: Create `NoteFile` with backdated `createdAt`. -> `PERMISSION_DENIED`.
7. **Immutable Field Mutation**: Update `NoteFile` changing `ownerId` or `createdAt`. -> `PERMISSION_DENIED`.
8. **Revoked-Access Annotation Bypass**: Create `Annotation` on a `NoteFile` where `accessGranted == false`. -> `PERMISSION_DENIED`.
9. **Orphaned Annotation**: Create `Annotation` when parent `NoteFile` does not exist. -> `PERMISSION_DENIED`.
10. **Unbounded Array Exhaustion**: Create `NoteFile` with 15 `tags` or `Annotation` with 600 `points`. -> `PERMISSION_DENIED`.
11. **Value Poisoning on Update**: Update `NoteFile` `accessGranted` to string `"true"` instead of boolean. -> `PERMISSION_DENIED`.
12. **Blanket User List Scraping**: Call `list` on `/users` collection. -> `PERMISSION_DENIED`.
