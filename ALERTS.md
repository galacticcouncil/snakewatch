# Alerts System Configuration

The SnakeWatch alerts system provides real-time monitoring and Slack notifications for various blockchain events. It supports several types of alerts: health factor monitoring, interest rate monitoring, price delta monitoring, and contract deployment monitoring.

## Quick Start

1. Set up your Slack webhook URL
2. Configure alert conditions via environment variables
3. Start SnakeWatch - alerts will be initialized automatically

## Environment Variables

### ALERT_WEBHOOK_SLACK (Required)
**Type:** URL string  
**Purpose:** Slack webhook endpoint for sending alert notifications

```bash
ALERT_WEBHOOK_SLACK="https://hooks.slack.com/services/YOUR/WEBHOOK/URL"
```

### ALERT_HF (Health Factor Monitoring)
**Type:** JSON array of `[account, threshold]` pairs  
**Purpose:** Monitor account health factors and alert when they drop below thresholds

```bash
ALERT_HF='[["12xgGUHYjGRxFxbvdmC24RbBKwnhWnhjUtZ121whCfFk4w59", 1.01], ["another_account", 1.05]]'
```

**Alert Behavior:**
- **🚨 TRIGGERED**: When account health factor < configured threshold
- **✅ RESOLVED**: When account health factor >= configured threshold

### ALERT_RATE (Interest Rate Monitoring)
**Type:** JSON array of `[reserve, type, rate]` triples  
**Purpose:** Monitor annual percentage yields (APY) and alert when they exceed thresholds

```bash
ALERT_RATE='[["DOT", "borrow", "5%"], ["GDOT", "supply", "10%"], ["USDT", "borrow", "8%"]]'
```

**Rate Types:**
- `"borrow"` - Variable borrowing rates (APY with compounding)
- `"supply"` - Liquidity supply rates (APY with compounding)

**Alert Behavior:**
- **Borrow rates**: 🚨 TRIGGERED when APY > threshold, ✅ RESOLVED when APY <= threshold
- **Supply rates**: 🚨 TRIGGERED when APY < threshold, ✅ RESOLVED when APY >= threshold

**Technical Note:** Rates are automatically converted from AAVE's Ray format (27 decimals) to APR, then converted to APY using continuous compounding (`APY = e^(APR) - 1`) to accurately reflect AAVE's block-by-block interest accrual.

### ALERT_PRICE_DELTA (Price Change Monitoring)
**Type:** JSON array of `[pair, percentage, window]` triples  
**Purpose:** Monitor price changes over time windows and alert on significant moves

```bash
ALERT_PRICE_DELTA='[["GDOT/DOT", "5%", "10m"], ["GDOT/USDT", "10%", "1m"], ["DOT/USDT", "15%", "1h"]]'
```

**Time Window Format:**
- `s` - seconds (e.g., "30s")
- `m` - minutes (e.g., "10m")
- `h` - hours (e.g., "2h")
- `d` - days (e.g., "1d")

**Alert Behavior:**
- **🚨 TRIGGERED**: When price changes more than specified percentage within time window
- **Auto-reset**: Time window resets after each trigger (no explicit resolution notification)

### ALERT_DEPLOYMENT (Contract Deployment Monitoring)
**Type:** boolean toggle (`1` / `true` / `yes` / `on` to enable; unset or anything else disables)
**Purpose:** Notify on EVM contract deployments except confirmed Looper positions

```bash
ALERT_DEPLOYMENT=true
```

**Alert Behavior:**
- **🚨 TRIGGERED**: Fires once per reported contract with its address, block number and
  an intel report on the fresh contract
- SnakeWatch skips a Looper position only when its EIP-1167 proxy points to
  `0xdae510c0e55d6d6c845366361ed3eb989a064cc0` and the Looper factory
  (`0xc9efdc68f8a107a27ab4ac614eb3c5ed25b95522`) emits `PositionCreated` for that
  address in the same extrinsic. Other deployments in the batch still trigger alerts.
- No resolution state — each deployment is a standalone notification

**Detection:** Rather than relying on `evm.Created` (which Frontier only emits for top-level
deploys), the watcher inspects every `ethereum.Executed` and flags any touched address whose
bytecode went from empty to non-empty in that block. This catches factory / CREATE2
deployments too. At init it preseeds the set of already-deployed contracts (from
`evm.accountCodes`) so calls to existing contracts are skipped without a chain read. When the
alert is disabled the handler is not registered at all — zero overhead.

**Contract intel:** Each alert enriches the bare address with static and live analysis,
one line per fact that could be established (missing probes degrade the alert, never block it):
- **bytecode**: size, dispatcher selectors mapped to well-known function names, and a
  fingerprint classification (ERC20 / ERC721 / ERC1155 / ERC4626 vault / UUPS / EIP-1167
  minimal proxy). The opcode walk skips PUSH immediates and strips CBOR metadata, so data
  bytes don't count as instructions.
- **risky opcodes**: ⚠️ flags `selfdestruct`, `delegatecall`, `create`, `create2`
- **proxy resolution**: EIP-1967 implementation / admin / beacon slots, EIP-1167 clone target
- **token probe**: `name()` / `symbol()` / `decimals()` / `totalSupply()` and `owner()`
  via `eth_call` (works through proxies)
- **deployer**: transaction count and whether the EVM address is bound to a substrate account
- **origin**: top-level deploy vs `via` the transaction target (classified too) + tx hash

### BIL Vault + 2-Pool-BIL Feed
**Type:** always on (no configuration)
**Purpose:** Report BIL activity to Discord — the BIL vault lifecycle plus swaps in the
2-Pool-BIL stableswap.

**What it reports:**
- **Vault lifecycle** (ERC-4626 / ERC-7540 vault at `0x6a21891Db0940491603f3ccA0a9f4DBA4c6E810C`):
  deposits, redemption requests, redemptions fulfilled / partially filled, cancellations, and
  settled claims. HOLLAR amounts are shown as HOLLAR (asset 222); share amounts as BIL (asset 55).
- **2-Pool-BIL swaps** (stableswap pool `10055`, assets BIL=55 / HOLLAR=222). These swaps are
  reported by the BIL feed and skipped by the generic stableswap handler so they post exactly once.
- **BIL money-market borrows** are handled by the generic Aave feed and marked with 🇧🇷.

**Behavior:** Discord broadcast only (like the borrowing / stableswap feeds), not the Slack alert
subsystem. Always registered — no toggle.

### Gamma Vault Feed (concentrated liquidity)
**Type:** always on (no configuration)
**Purpose:** Report liquidity added to / removed from the Gamma Hypervisor vaults that manage
Hydration's concentrated-liquidity pools, in the same shape as the xyk liquidity lines.

**What it reports:**
- **Deposits** (`Hypervisor.Deposit`): `💦 **13.6 aDOT** + **106.8 HOLLAR** liquidity added by <account>`.
  Deposits arrive through UniProxy, which passes the caller as the token source, so the event's
  `sender` is the real depositor.
- **Withdrawals** (`Hypervisor.Withdraw`): `🚰 **13.6 aDOT** + **106.8 HOLLAR** liquidity removed by <account>`.
- Single-sided legs (amount 0) are dropped from the line. Whale-sized values (`WHALE_AMOUNT`) swap
  the account icon for 🐋, like every other feed.
- Swaps through the pool are **not** reported here — they already surface via the router feed.
  Keeper rebalances are ignored.

**Vaults:** the address → pool-asset map lives in `src/handlers/gamma.js` (`VAULTS`). Currently the
aDOT/HOLLAR 0.3% vault at `0xa206D0959813f17c17C87147271C49065438648A` (token0 = aDOT `1001`,
token1 = HOLLAR `222`). Adding a vault is one entry.

**Behavior:** Discord broadcast only (like the xyk / BIL feeds), not the Slack alert subsystem.
Always registered — no toggle.

### Juicer vault deposits and withdrawals

Snakewatch posts to Discord for every vault holding `VAULT_ROLE` on Juicer's shared
SubLoop at the event block. Newly registered vaults are picked up automatically.
`JUICER_SUBLOOP` defaults to the Hydration mainnet loop. Set it to the loop proxy
address when running against a different Juicer deployment.

- A deposit shows the collateral amount and the account credited by the vault, including deposits routed through an adapter.
- A withdrawal request shows the owner and the amount requested in vault shares.
- A payout shows the collateral delivered to the receiver by each `Claimed` event, including partial claims.
  Keeper settlement makes funds claimable and produces no additional feed message.

Each message ends with the remaining deposit capacity in collateral units at the end of the event block.
The feed displays tBTC collateral amounts as BTC.
Vaults using `stayingAssets()` free capacity on the withdrawal request. Earlier vaults using
`totalAssets()` free it on payout. The feed says “increasing capacity to” at the stage that frees room.
Full vaults show zero remaining. If either read fails, the message says remaining capacity is unavailable.

```text
<account> deposited **0.01 BTC** to 🍊 Juicer lowering capacity to 2.21 BTC
<account> requested a withdrawal of **0.005 jBTC** from 🍊 Juicer increasing capacity to 2.215 BTC
<account> has withdrawn **0.005 BTC** from 🍊 Juicer (2.215 BTC remaining)
```

### ICE Intent Fills

**Purpose:** Report intents settled by ICE (`ice.submit_solution`) per intent owner, batched so that
partially fillable limit orders that take a small fill every block don't spam the feed.

**What it reports:**
- Fills (`intent.IntentResovedPartially`, `intent.DcaTradeExecuted`, `intent.IntentResolved`) are
  buffered per intent id and posted as one line, like DCA trades:
  `<account> split over 36 swaps **0.7908 HOLLAR** for **0.7436 PRIME**`. A single fill is posted as
  a plain `swapped` line.
- A batch is posted when its fills span more than 50 blocks (the DCA window), when no fill has come
  for 50 blocks, or right away when the intent resolves, is canceled, expires or completes.
- DCA intents whose period is 50 blocks or more are posted on every trade, without batching.
- Owner and asset pair come from `intent.intents` / `intent.intentOwner` at the parent block.
- `router.Executed` inside an ICE solution is skipped. The router trades there are the solver's net
  residual, not per-user swaps.

**Behavior:** Discord broadcast only, always registered. Pending batches are flushed on shutdown.

## Complete Configuration Example

```bash
# Slack webhook (required)
ALERT_WEBHOOK_SLACK="https://hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX"

# Health factor monitoring
ALERT_HF='[
  ["12xgGUHYjGRxFxbvdmC24RbBKwnhWnhjUtZ121whCfFk4w59", 1.01],
  ["5FHneW46xGXgs5mUiveU4sbTyGBzmstUspZC92UhjJM694ty", 1.05],
  ["5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY", 1.02]
]'

# Interest rate monitoring
ALERT_RATE='[
  ["DOT", "borrow", "5%"],
  ["GDOT", "supply", "10%"],
  ["USDT", "borrow", "8%"],
  ["HDX", "supply", "15%"]
]'

# Price delta monitoring
ALERT_PRICE_DELTA='[
  ["GDOT/DOT", "5%", "10m"],
  ["GDOT/USDT", "10%", "1m"],
  ["DOT/USDT", "15%", "1h"],
  ["HDX/USDT", "20%", "30m"]
]'
```

## Alert Message Format

### Health Factor Alerts
```
🚨 **ALERT TRIGGERED** - Account 12xg...k4w59 health factor 0.950 < 1.01
✅ **ALERT RESOLVED** - Account 12xg...k4w59 health factor 1.050 >= 1.01
```

### Interest Rate Alerts
```
🚨 **ALERT TRIGGERED** - DOT borrow rate 6.54% APY exceeds threshold 5%
✅ **ALERT RESOLVED** - DOT borrow rate 4.08% APY within threshold 5%
```

### Price Delta Alerts
```
🚨 **ALERT TRIGGERED** - GDOT/DOT price changed 6.00% (1.000000 → 1.060000) in 10m
```

### Contract Deployment Alerts
```
🚨 **ALERT TRIGGERED** - New contract deployed at `0x6a21891db0940491603f3cca0a9f4dba4c6e810c` in block #12860846
├ EIP-1967 proxy — 209 B
├ token "Brazilian Invoice Loans" (BIL, 18 dec, supply 0)
├ impl `0x804d2Fd6951d60510BBF6Fe2fE9F90829aB06BDa`
├ deployer `0x71feb8b2849101a6e62e3369eaafdc6154cd0bc0` — 395 txs, unbound
├ top-level deploy
└ tx `0xfa91c9295f7700610e4c346541b5232a8011f9b758c0dba90c3c4d738698e65e`
```

## Monitoring & Management

### API Endpoints

The alerts system provides HTTP endpoints for monitoring:

#### Active Alerts
```bash
GET /alerts/active
```
Returns current active alerts and configurations.

#### Alert History
```bash
GET /alerts/history
```
Returns recent alert history (last 100 entries).

#### Configuration
```bash
GET /alerts/config
```
Returns current alert configurations.

### Prometheus Metrics

The alerts system exposes metrics for monitoring:

- `alerts_active_alerts` - Number of currently active alerts by type
- `alerts_alert_triggers_total` - Total number of alert triggers by type and state
- `alerts_webhook_notifications_total` - Total webhook notifications sent
- `alerts_alert_history_size` - Size of alert history

## Technical Details

### Alert States
- **PENDING**: Alert condition not met
- **TRIGGERED (BAD)**: Alert condition met, notification sent
- **RESOLVED (GOOD)**: Alert condition no longer met, resolution notification sent

### Deduplication
The system prevents duplicate alerts for the same condition. An alert will only trigger once until it's resolved.

### Error Handling
- Webhook failures are logged but don't stop the system
- Network errors are handled gracefully
- Invalid configurations are logged with errors

### Memory Management
- Alert history is limited to 1000 entries (auto-pruned to 500 when limit reached)
- Price windows maintain only necessary data points within the configured time window
- Active alerts are stored in memory for fast access

## Troubleshooting

### Common Issues

#### Webhook Not Working
```bash
# Check webhook URL format
echo $ALERT_WEBHOOK_SLACK

# Test webhook manually
curl -X POST -H 'Content-type: application/json' \
  --data '{"text":"Test message"}' \
  $ALERT_WEBHOOK_SLACK
```

#### Invalid JSON Configuration
```bash
# Validate JSON format
echo $ALERT_HF | jq .
echo $ALERT_RATE | jq .
echo $ALERT_PRICE_DELTA | jq .
```

#### No Alerts Triggering
1. Check that conditions are actually met
2. Verify account addresses and asset symbols are correct
3. Check logs for configuration errors
4. Ensure webhook URL is accessible

## Integration Examples

### Docker Compose
```yaml
version: '3.8'
services:
  snakewatch:
    image: snakewatch
    environment:
      - ALERT_WEBHOOK_SLACK=https://hooks.slack.com/services/...
      - ALERT_HF=[["account1", 1.01], ["account2", 1.05]]
      - ALERT_RATE=[["DOT", "borrow", "5%"]]
      - ALERT_PRICE_DELTA=[["GDOT/DOT", "5%", "10m"]]
```

### Kubernetes ConfigMap
```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: snakewatch-alerts
data:
  ALERT_WEBHOOK_SLACK: "https://hooks.slack.com/services/..."
  ALERT_HF: '[["account1", 1.01], ["account2", 1.05]]'
  ALERT_RATE: '[["DOT", "borrow", "5%"]]'
  ALERT_PRICE_DELTA: '[["GDOT/DOT", "5%", "10m"]]'
```
