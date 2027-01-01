# Live data contract

## Required members

The required set is:

- required protocols: `navi-lending`, `suilend`, `fluid-lending`, `current-lending`
- core NAVI pools: `USDC`, `USDSUI`, `SUI`
- required coins: SUI, USDC, and USDSUI
- core NAVI GraphQL pool ids: `0`, `10`, `34`
- every major competitor yield pool id in `REQUIRED_YIELD_POOL_IDS`
- every major competitor on-chain reserve id in `REQUIRED_ONCHAIN_POOL_IDS`
- the configured Volo vault ids in `lib/required-members.ts`

Every displayed competitor pool on the 2027-01-01 capture is required, including the smaller Suilend USDT, Current USDT, and Current WBTC pools. The other 32 NAVI GraphQL pool ids are optional, and a present row must still be valid.

Every other row is optional. An optional row may be absent. It may not be malformed.

These checks are unconditional. Replacing a required pool id while keeping the project name makes the source incomplete.

No required member ages out automatically. A missing required pool keeps the dashboard from status ok and from saving a baseline.

## REQUIRED_ID_OVERRIDES

Set `REQUIRED_ID_OVERRIDES` to a JSON object to retire a required id without a code change.

Keys are `source:id`, for example `yields:f57bcee2-9eac-565b-a9a9-88c15e040196`.

A value must be the literal `"retired"`, or an object `{ "value": null, "reason": "<non-empty string>" }`. Any other value, including `false`, `""`, or a bare `null`, is an error.

Core NAVI pools `naviPools:USDC`, `naviPools:USDSUI`, `naviPools:SUI`, and GraphQL ids `0`, `10`, and `34` cannot be retired by override.

Malformed JSON, an unknown key, or a wrong-case key is not ignored. The dashboard degrades, caps the displayed score, and shows the error. Active overrides are shown on the methodology view.

## Optional fee and revenue nulls

`ALLOW_NULL_OPTIONAL_FEE_REVENUE` defaults to true. While it is true, a null `total30d` on an optional fee or revenue row is accepted. This remains pending the owner's decision. Set the switch to `false` to reject those nulls.
