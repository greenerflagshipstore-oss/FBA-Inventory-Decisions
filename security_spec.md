# Security Spec

Here are the details for the `firestore.rules`

1. Data Invariants: 
"An ASIN data document must always belong to a verified user. `userId` in the payload must strictly match `request.auth.uid`. Field values `unitCost`, `inboundFee`, `fbaFee`, `volume`, `weight`, and `tierX` must be numbers."

2. The "Dirty Dozen" Payloads:
- Payload with missing `unitCost`
- Payload with extra shadow field (e.g. `isAdmin: true`)
- Payload with `userId` mismatching `request.auth.uid`
- Payload for create with `updatedAt` without `createdAt`
- Payload with non-number `weight`
- Payload modifying someone else's document in another `userId` path
- Read requested on another user's `userId` path
- Payload where list queries are unauthenticated or filter by wrong userId
- Payload missing `createdAt` field on create
- Update Payload missing `updatedAt` field or having `updatedAt != request.time`
- Payload trying to update `createdAt` field
- Payload trying to update `userId` field

3. The Test Runner will be created in `firestore.rules.test.ts`.
