# NAVI Intel — Sui DeFi Competitive OS

Private executive intelligence dashboard for NAVI Labs. Live data only; missing metrics render as `—` with an `Unavailable` badge.

## Scripts

- `npm run dev` — local server
- `npm run typecheck`
- `npm run lint`
- `npm test`
- `npm run build`
- `npm start`

## Data

Server aggregator pulls PRISM-verified keyless APIs (DefiLlama, Merkl v4 `chainId=5`, NAVI Open API, Sui GraphQL, Wormhole Scan) plus on-chain reserve liquidity for Suilend, Current, and Fluid. `GET /api/dashboard` caches for 5 minutes. Manual refresh uses `POST /api/dashboard/refresh`. Missing values stay Unavailable, Partial, or Stale with a reason.
