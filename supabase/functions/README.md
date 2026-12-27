# Edge functions

Deployed to the `cappers-and-code` Supabase project. Secrets are never in this repo: Stripe keys and the publish secret live in `pipeline_config` and are read with the service role inside the functions.

| Function          | JWT                                                    | Purpose                                                                                                                                            |
| ----------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `stripe-webhook`  | off (Stripe signature)                                 | Mirrors Checkout / subscription / refund events into `subscriptions`.                                                                              |
| `stripe-checkout` | on                                                     | Creates a Checkout Session for the signed-in user (`{ plan: 'monthly'                                                                              | 'founder_season' }`). |
| `stripe-portal`   | on                                                     | Returns a Customer Portal link for the signed-in user.                                                                                             |
| `site`            | off (public pages)                                     | Landing page with web sign-in and checkout, `/success`, and the legal pages under `/legal/*`.                                                      |
| `push`            | off (JWT checked inside; `x-sync-secret` for `notify`) | Push alerts for the Discord feed: member subscribe/unsubscribe/status/test, and `notify` from the `feed_posts` trigger. See `docs/PUSH_ALERTS.md`. |

`live-odds` (JWT on, plus `is_admin()` inside) serves the Edge Board at `/live`. It needs the function secret `ODDS_API_KEY`. Optional: `LIVE_CREDIT_FLOOR` (default 150, protects the NFL pipeline when both share a key) and `LIVE_ODDS_SECONDS` (default 20). Pulls are cached in `live_odds_cache`; fired bets are logged to `live_picks`.

Deploy with the Supabase CLI (`supabase functions deploy <name> --project-ref vcduwtgbclkwcxquqicl`) or through the Supabase MCP `deploy_edge_function` tool. `stripe-webhook`, `site` and `push` must be deployed with `--no-verify-jwt`.
