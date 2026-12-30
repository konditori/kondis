# The images docker/docker-compose.yml runs. CI publishes them with
# .github/workflows/docker.yml. To build them locally:
#
#   docker buildx bake --load
#
# One bake run builds the workerd Dockerfile's shared builder stage once for all
# five of its images.

variable "REGISTRY" {
  default = "ghcr.io/konditori"
}

# Comma-separated image tags, such as "v0.1.0,latest".
variable "TAGS" {
  default = "dev"
}

variable "REVISION" {
  default = ""
}

variable "SOURCE" {
  default = "https://github.com/konditori/kondis"
}

function "tags" {
  params = [image]
  result = [for tag in split(",", TAGS) : "${REGISTRY}/${image}:${tag}"]
}

group "default" {
  targets = ["server", "migrate", "pgbouncer", "images", "video", "postgres"]
}

target "_common" {
  platforms = ["linux/amd64"]
  labels = {
    "org.opencontainers.image.source"   = SOURCE
    "org.opencontainers.image.licenses" = "AGPL-3.0-or-later"
  }
}

target "_workerd" {
  inherits   = ["_common"]
  context    = "."
  dockerfile = "deployment/workerd/Dockerfile"
}

# For the images that hold Kondis's own code, which change with every release.
target "_release" {
  labels = {
    "org.opencontainers.image.revision" = REVISION
  }
}

# For the images that rarely change. `docker compose up` replaces a container when its image has another ID, and an upgrade
# that replaces the database stops the server for longer. So a build that changes nothing in them has to give the same ID:
# they name no commit and have no provenance attestation, which holds the commit and the time of the build.
target "_same-id" {
  attest = ["type=provenance,disabled=true"]
}

target "server" {
  inherits = ["_workerd", "_release"]
  target   = "workerd"
  tags     = tags("kondis-server")
}

target "migrate" {
  inherits = ["_workerd", "_release"]
  target   = "migrate"
  tags     = tags("kondis-migrate")
}

target "pgbouncer" {
  inherits = ["_workerd", "_same-id"]
  target   = "pgbouncer"
  tags     = tags("kondis-pgbouncer")
}

target "images" {
  inherits = ["_workerd", "_release"]
  target   = "images"
  tags     = tags("kondis-images")
}

target "video" {
  inherits = ["_workerd", "_release"]
  target   = "video"
  tags     = tags("kondis-video")
}

target "postgres" {
  inherits = ["_common", "_same-id"]
  context  = "packages/postgres"
  args = {
    PG_MAJOR        = "18"
    VECTORCHORD_TAG = "1.5.0"
  }
  tags = tags("kondis-postgres")
}
