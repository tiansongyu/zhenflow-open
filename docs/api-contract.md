# ZhenFlow REST API Contract (`/api/v1`)

All four ZhenFlow clients — **Web / Mobile PWA / Car Mode** (`apps/web`), **Android TV** (`apps/tv`), and **Nintendo Switch / Desktop Native** (`apps/native`) — communicate through this canonical JSON contract.

Any custom backend (Rust, Go, Node.js, Python) or custom [`MediaProvider`](../server/crates/zhenflow-server/src/provider/mod.rs) adapter that implements these routes works across every client automatically.

## 1. Health & Auth

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health/live` | Liveness probe (`{"status":"ok"}`) |
| `GET` | `/api/v1/health/ready` | Readiness probe + active `MediaProvider` name |
| `GET` | `/api/v1/auth/methods` | Returns `{ sms_enabled, open_registration, sms_cooldown_secs, sms_valid_secs }` |
| `POST` | `/api/v1/auth/register` | Register account with Argon2id password hash; sets `zf_refresh_token` & `zf_device_id` cookies |
| `POST` | `/api/v1/auth/login` | Login with single-device session deduplication (`zf_device_id`) |
| `POST` | `/api/v1/auth/refresh` | Rotate refresh token & mint new 30-minute JWT access token |
| `POST` | `/api/v1/auth/logout` | Revoke active session while retaining `zf_device_id` |
| `POST` | `/api/v1/auth/tv-qr/start` | Start RFC 8628 device QR authorization flow for Android TV / Switch |
| `GET` | `/api/v1/auth/tv-qr/{session_id}` | Poll device QR authorization status (`pending` / `approved` / `expired`) |
| `POST` | `/api/v1/auth/tv-qr/approve` | Approve a 6-character `user_code` from an authenticated Web/Mobile session |

## 2. Catalog, Discovery & Playback (`MediaProvider`)

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/v1/home` | Hero card, hourly & `visit_seed`-randomized shelves, and (when authenticated) `continue_watching`, `watchlist`, `recent_history` |
| `GET` | `/api/v1/catalog` | Filterable catalog (`kind`, `category`, `genre`, `year`, `sort`, `visit_seed`, `limit`, `offset`) with natural randomized default ordering |
| `GET` | `/api/v1/search?q=...` | Full-text and Pinyin initial search across titles, aliases, and genres |
| `GET` | `/api/v1/search/suggest?q=...` | Low-latency autocomplete for search bars and TV A-Z keyboards |
| `GET` | `/api/v1/search/hot` | Randomized trending/suggested search terms (`limit`, `visit_seed`) |
| `GET` | `/api/v1/media/{id}` | Detailed metadata, season counts, and source summary; pass `?bundle=true` to inline `initial_items` and `initial_sources` in a single round trip |
| `GET` | `/api/v1/media/{id}/items` | Season-grouped episodes with pagination and `prev_item` / `next_item` pointers |
| `GET` | `/api/v1/items/{item_id}/sources` | Selectable stream lanes for a playable item |
| `GET` | `/api/v1/items/{item_id}/subtitles` | WebVTT / SRT subtitle tracks for a playable item |
| `POST` | `/api/v1/playback/resolve` | Returns a `PlaybackPlan` (`delivery_mode`, `protocol`, `url`, `quality_variants`, `subtitles`, `resume_position_ms`) |

## 3. User Space, History & Search History

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` / `PATCH` | `/api/v1/me` | Fetch or update display name and avatar color |
| `POST` | `/api/v1/me/password` | Change password |
| `GET` / `PATCH` | `/api/v1/me/preferences` | Persist playback preferences (`auto_skip_intro`, locale, etc.) |
| `GET` / `DELETE` | `/api/v1/me/sessions` | Inspect and revoke active per-device sessions |
| `GET` / `PUT` / `DELETE` | `/api/v1/me/watchlist/{media_id}` | Manage watchlist (`want_to_watch` / `watching` / `watched`) |
| `GET` / `DELETE` | `/api/v1/me/history` | View deduplicated watch history (latest entry per media) or clear all history |
| `GET` / `POST` / `DELETE` | `/api/v1/me/search-history` | List paginated account search history, record a sanitized query, or clear all search history |
| `DELETE` | `/api/v1/me/search-history/{id}` | Remove a single search history entry |
| `POST` | `/api/v1/me/merge-guest` | Merge local guest watchlist, playback progress, watch history, and search history upon login |
| `PUT` | `/api/v1/me/progress/{item_id}` | Report millisecond playback progress; auto-marks complete at >= 92% and returns `next_item_id` |

## 4. Admin Portal

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `POST` | `/api/v1/admin/login` | Admin authentication (also aliased at `/api/v1/admin/auth/login`) |
| `GET` | `/api/v1/admin/overview` | Live 15-minute online users/devices, 24h DAU, active sessions, device breakdown, and audit trail |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/v1/admin/users` | User lifecycle and password resets |
| `GET` / `DELETE` | `/api/v1/admin/sessions` | Live session inspection (`online_only`, `active_only`) and revocation |
| `GET` | `/api/v1/admin/audits` | Recent administrative audit events |
