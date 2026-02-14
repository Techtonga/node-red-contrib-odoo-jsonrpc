# Changelog

All notable changes to this project will be documented in this file.

## [1.0.0] - 2026-02-14

### Added

- **odoo-server** - Configuration node with dual API support
  - JSON-RPC for Odoo 14, 15, 16, 17, 18 (username + password)
  - JSON-2 API for Odoo 19+ (API key authentication)
  - Automatic session caching and re-authentication
- **odoo-api** - Full CRUD operations node
  - Operations: `search_read`, `read`, `search_count`, `create`, `write`, `unlink`, `execute_kw`, `call_button`
  - Dynamic parameters from `msg` properties or node configuration
  - Configurable output field
  - Real-time status indicators
- **odoo-event** - MQTT-to-Odoo event bridge node
  - Routes IoT events (tool pickup, return, door open/close) to Odoo methods
  - QR code validation workflow
  - Container heartbeat synchronization
  - Designed for rental/equipment management, adaptable to any domain
- Zero external dependencies (uses Node.js built-in `http`/`https`)
- Example flows for common use cases
- Odoo purple (#714B67) branding in node palette
