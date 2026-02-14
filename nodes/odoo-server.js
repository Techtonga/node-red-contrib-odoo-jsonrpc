/**
 * Odoo Server configuration node.
 * Stores connection details and handles authentication for Odoo 14-18 (JSON-RPC)
 * and Odoo 19+ (JSON-2 API).
 */
module.exports = function (RED) {
  const https = require("https");
  const http = require("http");

  function OdooServerNode(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    node.url = (config.url || "").replace(/\/+$/, "");
    node.database = config.database || "";
    node.apiVersion = config.apiVersion || "jsonrpc"; // "jsonrpc" or "json2"
    node.username = node.credentials.username || "";
    node.password = node.credentials.password || "";
    node.apiKey = node.credentials.apiKey || "";

    // Cached UID (for JSON-RPC auth)
    node._uid = null;
    node._authPromise = null;

    /**
     * Authenticate with Odoo (JSON-RPC). Returns uid.
     * Caches the result for the session.
     */
    node.authenticate = async function () {
      if (node._uid) return node._uid;

      // Prevent concurrent auth calls
      if (node._authPromise) return node._authPromise;

      node._authPromise = (async () => {
        const body = {
          jsonrpc: "2.0",
          id: 1,
          method: "call",
          params: {
            service: "common",
            method: "authenticate",
            args: [node.database, node.username, node.password, {}],
          },
        };

        const result = await node._httpPost(node.url + "/jsonrpc", body);

        if (result.error) {
          throw new Error(
            "Odoo auth error: " +
              (result.error.data?.message || result.error.message || JSON.stringify(result.error))
          );
        }

        const uid = result.result;
        if (!uid || uid === false) {
          throw new Error("Authentication failed: invalid credentials");
        }

        node._uid = uid;
        node.log("Authenticated to Odoo as uid=" + uid);
        return uid;
      })();

      try {
        const uid = await node._authPromise;
        return uid;
      } finally {
        node._authPromise = null;
      }
    };

    /**
     * Execute a method on an Odoo model.
     * Supports both JSON-RPC (Odoo 14-18) and JSON-2 (Odoo 19+).
     *
     * @param {string} model   - Odoo model name (e.g., "res.partner")
     * @param {string} method  - Method to call (e.g., "search_read")
     * @param {Array}  args    - Positional arguments
     * @param {Object} kwargs  - Keyword arguments
     * @returns {Promise<any>} - Method result
     */
    node.call = async function (model, method, args, kwargs) {
      if (node.apiVersion === "json2") {
        return node._callJson2(model, method, args, kwargs);
      }
      return node._callJsonRpc(model, method, args, kwargs);
    };

    /**
     * JSON-RPC call (Odoo 14-18).
     */
    node._callJsonRpc = async function (model, method, args, kwargs) {
      const uid = await node.authenticate();

      const body = {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "call",
        params: {
          service: "object",
          method: "execute_kw",
          args: [node.database, uid, node.password, model, method, args || [], kwargs || {}],
        },
      };

      const result = await node._httpPost(node.url + "/jsonrpc", body);

      if (result.error) {
        const errMsg =
          result.error.data?.message || result.error.message || JSON.stringify(result.error);
        // Reset auth on access denied
        if (errMsg.includes("AccessDenied") || errMsg.includes("Session expired")) {
          node._uid = null;
        }
        throw new Error("Odoo RPC error: " + errMsg);
      }

      return result.result;
    };

    /**
     * JSON-2 API call (Odoo 19+).
     * Uses simple HTTP POST with API key authentication.
     */
    node._callJson2 = async function (model, method, args, kwargs) {
      const url = node.url + "/json/2/" + model + "/" + method;
      const headers = {
        "Content-Type": "application/json",
        Authorization: "Bearer " + node.apiKey,
        "X-Odoo-Database": node.database,
      };

      // JSON-2 uses named parameters only
      const body = kwargs || {};
      if (args && args.length > 0) {
        // For search_read, args[0] is domain
        if (method === "search_read" || method === "search" || method === "search_count") {
          body.domain = args[0];
        } else if (method === "read") {
          body.ids = args[0];
        } else if (method === "create") {
          body.values = args[0];
        } else if (method === "write") {
          body.ids = args[0];
          body.values = args[1];
        } else if (method === "unlink") {
          body.ids = args[0];
        }
      }

      const result = await node._httpPost(url, body, headers);
      return result.result || result;
    };

    /**
     * Low-level HTTP POST helper.
     */
    node._httpPost = function (url, body, extraHeaders) {
      return new Promise((resolve, reject) => {
        const parsed = new URL(url);
        const isHttps = parsed.protocol === "https:";
        const lib = isHttps ? https : http;

        const headers = {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(extraHeaders || {}),
        };

        const postData = JSON.stringify(body);
        headers["Content-Length"] = Buffer.byteLength(postData);

        const options = {
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 8069),
          path: parsed.pathname + parsed.search,
          method: "POST",
          headers: headers,
          timeout: 30000,
        };

        const req = lib.request(options, (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => {
            try {
              resolve(JSON.parse(data));
            } catch (e) {
              reject(new Error("Invalid JSON response: " + data.substring(0, 200)));
            }
          });
        });

        req.on("error", reject);
        req.on("timeout", () => {
          req.destroy();
          reject(new Error("Request timeout"));
        });

        req.write(postData);
        req.end();
      });
    };

    // Clear cache on close
    node.on("close", function () {
      node._uid = null;
    });
  }

  RED.nodes.registerType("odoo-server", OdooServerNode, {
    credentials: {
      username: { type: "text" },
      password: { type: "password" },
      apiKey: { type: "password" },
    },
  });
};
