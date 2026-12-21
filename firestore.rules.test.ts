/**
 * Payload-First Security TDD specification for Notes Firestore Rules.
 * Verifies that all 12 adversarial "Dirty Dozen" payloads are rejected by firestore.rules.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  expected: 'PERMISSION_DENIED' | 'ALLOW';
  payload?: Record<string, unknown>;
}

export const DIRTY_DOZEN_CASES: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Cross-Tenant File Creation',
    operation: 'create',
    path: '/users/userA/files/file_1',
    expected: 'PERMISSION_DENIED',
    payload: { id: 'file_1', ownerId: 'userB' },
  },
  {
    id: 2,
    name: 'Unverified Email Folder Write',
    operation: 'create',
    path: '/users/userA/folders/folder_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Shadow Field Injection on File',
    operation: 'create',
    path: '/users/userA/files/file_2',
    expected: 'PERMISSION_DENIED',
    payload: { id: 'file_2', ownerId: 'userA', isAdmin: true },
  },
  {
    id: 4,
    name: 'Owner Spoofing on Folder',
    operation: 'create',
    path: '/users/userA/folders/folder_2',
    expected: 'PERMISSION_DENIED',
    payload: { id: 'folder_2', ownerId: 'userB', name: 'MATHS', parentId: 'root' },
  },
  {
    id: 5,
    name: 'ID Poisoning with Oversized ID',
    operation: 'create',
    path: `/users/userA/folders/${'a'.repeat(200)}`,
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Client Timestamp Forgery',
    operation: 'create',
    path: '/users/userA/folders/folder_3',
    expected: 'PERMISSION_DENIED',
    payload: { createdAt: '2020-01-01T00:00:00Z' },
  },
  {
    id: 7,
    name: 'Immutable Owner Mutation on Update',
    operation: 'update',
    path: '/users/userA/files/file_1',
    expected: 'PERMISSION_DENIED',
    payload: { ownerId: 'userB' },
  },
  {
    id: 8,
    name: 'Revoked-Access Annotation Write',
    operation: 'create',
    path: '/users/userA/files/revoked_file/annotations/ann_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Orphaned Annotation Without Parent File',
    operation: 'create',
    path: '/users/userA/files/missing_file/annotations/ann_2',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Unbounded Tags Array Exhaustion',
    operation: 'update',
    path: '/users/userA/files/file_1',
    expected: 'PERMISSION_DENIED',
    payload: { tags: Array.from({ length: 15 }, (_, i) => `t${i}`) },
  },
  {
    id: 11,
    name: 'Value Poisoning on accessGranted',
    operation: 'update',
    path: '/users/userA/files/file_1',
    expected: 'PERMISSION_DENIED',
    payload: { accessGranted: 'true' },
  },
  {
    id: 12,
    name: 'Blanket User Collection List Scraping',
    operation: 'list',
    path: '/users',
    expected: 'PERMISSION_DENIED',
  },
];
