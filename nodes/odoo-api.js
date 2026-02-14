/**
 * Odoo API node - execute operations on Odoo models.
 * Supports: search_read, read, create, write, unlink, execute_kw, call_button.
 */
module.exports = function (RED) {
  function OdooApiNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.server = RED.nodes.getNode(config.server);
    node.operation = config.operation || "search_read";
    node.model = config.model || "";
    node.outputField = config.outputField || "payload";

    if (!node.server) {
      node.status({ fill: "red", shape: "ring", text: "no server configured" });
      return;
    }

    node.status({ fill: "grey", shape: "dot", text: "ready" });

    node.on("input", async function (msg, send, done) {
      send = send || function () { node.send.apply(node, arguments); };
      done = done || function (err) { if (err) node.error(err, msg); };

      // Resolve parameters from msg or config
      const model = msg.model || node.model;
      const operation = msg.operation || node.operation;

      if (!model) {
        node.status({ fill: "red", shape: "ring", text: "no model" });
        done(new Error("Model name is required. Set in node config or msg.model"));
        return;
      }

      node.status({ fill: "blue", shape: "dot", text: operation + " " + model });

      try {
        let result;

        switch (operation) {
          case "search_read":
            result = await doSearchRead(model, msg);
            break;
          case "read":
            result = await doRead(model, msg);
            break;
          case "search_count":
            result = await doSearchCount(model, msg);
            break;
          case "create":
            result = await doCreate(model, msg);
            break;
          case "write":
            result = await doWrite(model, msg);
            break;
          case "unlink":
            result = await doUnlink(model, msg);
            break;
          case "execute_kw":
            result = await doExecuteKw(model, msg);
            break;
          case "call_button":
            result = await doCallButton(model, msg);
            break;
          default:
            throw new Error("Unknown operation: " + operation);
        }

        // Set result on the configured output field
        RED.util.setMessageProperty(msg, node.outputField, result);
        msg.odoo = {
          model: model,
          operation: operation,
          timestamp: new Date().toISOString(),
        };

        node.status({
          fill: "green",
          shape: "dot",
          text: operation + " OK" + (Array.isArray(result) ? " (" + result.length + ")" : ""),
        });
        send(msg);
        done();
      } catch (err) {
        node.status({ fill: "red", shape: "ring", text: err.message.substring(0, 40) });
        done(err);
      }
    });

    // ── OPERATION IMPLEMENTATIONS ───────────────────────

    async function doSearchRead(model, msg) {
      const domain = msg.domain || msg.payload?.domain || [];
      const fields = msg.fields || msg.payload?.fields || [];
      const kwargs = {
        fields: fields.length ? fields : undefined,
        limit: msg.limit || msg.payload?.limit || undefined,
        offset: msg.offset || msg.payload?.offset || undefined,
        order: msg.order || msg.payload?.order || undefined,
      };
      // Remove undefined keys
      Object.keys(kwargs).forEach((k) => kwargs[k] === undefined && delete kwargs[k]);
      return node.server.call(model, "search_read", [domain], kwargs);
    }

    async function doRead(model, msg) {
      const ids = msg.ids || msg.payload?.ids || msg.payload;
      if (!Array.isArray(ids)) throw new Error("ids must be an array");
      const fields = msg.fields || msg.payload?.fields || [];
      const kwargs = fields.length ? { fields: fields } : {};
      return node.server.call(model, "read", [ids], kwargs);
    }

    async function doSearchCount(model, msg) {
      const domain = msg.domain || msg.payload?.domain || [];
      return node.server.call(model, "search_count", [domain], {});
    }

    async function doCreate(model, msg) {
      const values = msg.values || msg.payload?.values || msg.payload;
      if (!values || typeof values !== "object") throw new Error("values is required for create");
      return node.server.call(model, "create", [values], {});
    }

    async function doWrite(model, msg) {
      const ids = msg.ids || msg.payload?.ids;
      const values = msg.values || msg.payload?.values;
      if (!ids || !Array.isArray(ids)) throw new Error("ids (array) is required for write");
      if (!values || typeof values !== "object") throw new Error("values is required for write");
      return node.server.call(model, "write", [ids, values], {});
    }

    async function doUnlink(model, msg) {
      const ids = msg.ids || msg.payload?.ids || msg.payload;
      if (!Array.isArray(ids)) throw new Error("ids must be an array for unlink");
      return node.server.call(model, "unlink", [ids], {});
    }

    async function doExecuteKw(model, msg) {
      const method = msg.method || msg.payload?.method;
      if (!method) throw new Error("method is required for execute_kw");
      const args = msg.args || msg.payload?.args || [];
      const kwargs = msg.kwargs || msg.payload?.kwargs || {};
      return node.server.call(model, method, args, kwargs);
    }

    async function doCallButton(model, msg) {
      const ids = msg.ids || msg.payload?.ids;
      const button = msg.button || msg.method || msg.payload?.button;
      if (!ids || !Array.isArray(ids)) throw new Error("ids (array) is required for call_button");
      if (!button) throw new Error("button name is required");
      return node.server.call(model, button, [ids], {});
    }
  }

  RED.nodes.registerType("odoo-api", OdooApiNode);
};
