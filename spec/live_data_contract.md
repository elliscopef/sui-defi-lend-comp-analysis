# Live data contract

## Required members

The required set is limited to what the decision and head-to-head views need:

- required protocols: `navi-lending`, `suilend`, `fluid-lending`, `current-lending`
- core NAVI pools: `USDC`, `USDSUI`, `SUI`
- required coins: SUI, USDC, and USDSUI
- core NAVI GraphQL pool ids: `0`, `10`, `34`
- the configured Volo vault ids in `lib/required-members.ts`

Every other row is optional. An optional row may be absent. It may not be malformed.

These checks are unconditional. Replacing every required id with an unknown id makes the source incomplete.

## REQUIRED_ID_OVERRIDES

Set `REQUIRED_ID_OVERRIDES` to a JSON object to retire or replace a required id without a code change.

Keys are `source:id`, for example `naviPools:SUI` or `voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8`.

- `null` retires that id
- a string replaces it with another id

Example: `{"voloVaults:0x6e53ffe5b77a85ff609b0813955866ec98a072e4aaf628108e717143ec907bd8":null}`

Core-pool delisting is not automatic.
