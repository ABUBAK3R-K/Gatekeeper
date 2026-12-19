using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "policy-test", worker = (
      compatibilityDate = "2025-08-01",
      modules = [
        (name = "entry.js", esModule = embed "entry.js"),
        (name = "apps/gateway/src/policy-state.ts", esModule = embed "policy-state.js"),
        (name = "packages/core/src/token-bucket.ts", esModule = embed "token-bucket.js")
      ],
      bindings = [(name = "POLICY_STATE", durableObjectNamespace = (className = "ProjectPolicyState"))],
      durableObjectNamespaces = [(className = "ProjectPolicyState", uniqueKey = "test-project-policy", enableSql = true)],
      durableObjectStorage = (localDisk = "store")
    )),
    (name = "store", disk = (path = "data", writable = true))
  ]
);
