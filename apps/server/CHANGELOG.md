# What changed in the AIOS server

Each `## <version>` section is the release of the server image and its Helm chart at that version, tagged `server-v<version>`. The release workflow stops when the version has no section here.

## 0.1.0

- The first release: the server image for `linux/amd64` and `linux/arm64`, and the Helm chart that installs it on Kubernetes.
- One replica, with its database migration run as an init container before the server starts. The chart creates no Secret: the operator makes them and the server reads them as files.
