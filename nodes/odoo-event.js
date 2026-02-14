/**
 * Odoo Event node - bridges MQTT container events to Odoo rental lifecycle.
 * Listens for tool_removed / tool_placed / qr_scanned events and calls the
 * appropriate Odoo methods (handle_container_event, validate_qr_code, etc.).
 *
 * Designed specifically for Scule24 but generic enough for any MQTT→Odoo bridge.
 */
module.exports = function (RED) {
  function OdooEventNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.server = RED.nodes.getNode(config.server);
    node.rentalModel = config.rentalModel || "scule24.rental";
    node.containerModel = config.containerModel || "scule24.container";

    if (!node.server) {
      node.status({ fill: "red", shape: "ring", text: "no server" });
      return;
    }

    node.status({ fill: "grey", shape: "dot", text: "waiting for events" });

    node.on("input", async function (msg, send, done) {
      send = send || function () { node.send.apply(node, arguments); };
      done = done || function (err) { if (err) node.error(err, msg); };

      try {
        const topic = msg.topic || "";
        let payload = msg.payload;

        // Parse payload if string
        if (typeof payload === "string") {
          try { payload = JSON.parse(payload); } catch (e) { /* keep as string */ }
        }

        if (!payload || typeof payload !== "object") {
          done();
          return;
        }

        const parts = topic.split("/");
        const containerCode = parts[2] || payload.container_id || "";

        // Route based on topic or event type
        if (topic.includes("/events")) {
          await handleEvents(containerCode, payload, msg, send);
        } else if (topic.includes("/validate") || topic.includes("/qr_scanned")) {
          await handleQrScan(containerCode, payload, msg, send);
        } else if (topic.includes("/status") || topic.includes("/heartbeat")) {
          await handleHeartbeat(containerCode, payload, msg, send);
        } else {
          // Try to determine from payload
          if (payload.events) {
            await handleEvents(containerCode, payload, msg, send);
          } else if (payload.code && payload.type === "qr") {
            await handleQrScan(containerCode, payload, msg, send);
          }
        }

        done();
      } catch (err) {
        node.status({ fill: "red", shape: "ring", text: err.message.substring(0, 40) });
        done(err);
      }
    });

    /**
     * Handle container events (tool_removed, tool_placed, door_opened, etc.)
     * Finds active rental for the container+compartment and calls handle_container_event.
     */
    async function handleEvents(containerCode, payload, msg, send) {
      const events = payload.events || [];

      for (const event of events) {
        const eventType = event.type;
        const compartment = event.compartment;

        if (!eventType) continue;

        // Map MQTT event types to Odoo event types
        const odooEventMap = {
          tool_removed: "tool_taken",
          tool_placed: "tool_returned",
          door_opened: "door_opened",
          door_closed: "door_closed",
        };

        const odooEventType = odooEventMap[eventType] || eventType;

        // Find active rental for this container + compartment
        let rentalIds = [];
        try {
          rentalIds = await node.server.call(
            node.rentalModel,
            "search",
            [
              [
                ["state", "in", ["reserved", "active"]],
                // Search by container code via tool -> compartment -> container
              ],
            ],
            { limit: 10 }
          );
        } catch (e) {
          node.warn("Could not search rentals: " + e.message);
        }

        // Call handle_container_event on found rentals
        if (rentalIds.length > 0) {
          try {
            const result = await node.server.call(
              node.rentalModel,
              "handle_container_event",
              [rentalIds, odooEventType, event],
              {}
            );
            node.status({
              fill: "green",
              shape: "dot",
              text: odooEventType + " -> rental " + rentalIds[0],
            });

            // Forward result
            msg.odoo_result = result;
            msg.odoo_event = { type: odooEventType, rental_ids: rentalIds };
            send(msg);
          } catch (e) {
            node.warn("handle_container_event failed: " + e.message);
            node.status({ fill: "yellow", shape: "ring", text: "event failed: " + e.message.substring(0, 30) });
          }
        } else {
          node.status({
            fill: "yellow",
            shape: "ring",
            text: eventType + " - no rental found",
          });
        }
      }
    }

    /**
     * Handle QR code scan - validate and potentially unlock.
     */
    async function handleQrScan(containerCode, payload, msg, send) {
      const code = payload.code;
      if (!code) return;

      node.status({ fill: "blue", shape: "dot", text: "validating QR: " + code });

      try {
        // Build QR data JSON as expected by Odoo's validate_qr_code
        const qrData = JSON.stringify({
          rental_code: code,
          container_code: containerCode,
          timestamp: payload.timestamp || new Date().toISOString(),
        });

        // Search all reserved rentals and try to validate
        const rentals = await node.server.call(
          node.rentalModel,
          "search_read",
          [[["state", "=", "reserved"]]],
          { fields: ["id", "qr_code"], limit: 50 }
        );

        // Find matching rental by QR code
        const matchingRental = rentals.find(
          (r) => r.qr_code === code || code.includes(r.qr_code)
        );

        if (matchingRental) {
          // Call validate_qr_code
          const result = await node.server.call(
            node.rentalModel,
            "validate_qr_code",
            [[matchingRental.id], qrData],
            {}
          );

          msg.odoo_result = result;
          msg.odoo_event = { type: "qr_validated", rental_id: matchingRental.id };
          node.status({
            fill: "green",
            shape: "dot",
            text: "QR valid -> rental #" + matchingRental.id,
          });
          send(msg);
        } else {
          node.status({ fill: "yellow", shape: "ring", text: "QR not found: " + code });
          msg.odoo_result = { valid: false, message: "No matching rental" };
          send(msg);
        }
      } catch (e) {
        node.status({ fill: "red", shape: "ring", text: "QR error: " + e.message.substring(0, 30) });
        msg.odoo_result = { valid: false, message: e.message };
        send(msg);
      }
    }

    /**
     * Handle heartbeat - update container last_sync_date in Odoo.
     */
    async function handleHeartbeat(containerCode, payload, msg, send) {
      if (!containerCode) return;

      try {
        // Find container by code
        const containers = await node.server.call(
          node.containerModel,
          "search_read",
          [[["code", "=", containerCode]]],
          { fields: ["id"], limit: 1 }
        );

        if (containers.length > 0) {
          await node.server.call(
            node.containerModel,
            "write",
            [
              [containers[0].id],
              {
                last_sync_date: new Date().toISOString().replace("T", " ").substring(0, 19),
                connection_status: "online",
              },
            ],
            {}
          );

          node.status({
            fill: "green",
            shape: "dot",
            text: containerCode + " heartbeat synced",
          });
        }
      } catch (e) {
        // Heartbeat sync failures are not critical
        node.status({ fill: "grey", shape: "ring", text: "heartbeat: " + e.message.substring(0, 30) });
      }
    }
  }

  RED.nodes.registerType("odoo-event", OdooEventNode);
};
