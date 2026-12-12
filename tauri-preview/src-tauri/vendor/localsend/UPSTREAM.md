# LocalSend Rust core

Source is `packages/core` from [LocalSend v1.19.1](https://github.com/localsend/localsend/tree/e81861cbb444a423a86262b2731c917ba7ed2eaf/packages/core), commit `e81861cbb444a423a86262b2731c917ba7ed2eaf`. The upstream Apache 2.0 license is in [LICENSE](LICENSE).

LocalLink carries the core source and the web assets referenced at compile time. The standalone upstream stress example is omitted from the manifest. LocalLink patches V2 client registration to preserve extension fields and bound the registration response. The transfer client supports a fixed upload length and a selected local address. Its multicast adapter carries LocalLink capability fields and can send the legacy `announce: false` reply. The application locks the dependency graph in `src-tauri/Cargo.lock`.
