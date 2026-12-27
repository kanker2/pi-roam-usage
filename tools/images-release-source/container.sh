#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

here=$(cd -- "$(dirname -- "$0")" && pwd -P)
# shellcheck source=toolchain.lock
source "$here/toolchain.lock"

outside() {
    local p
    p=$(realpath -- "$1")
    [[ "$p" != *,* && "$p" != *$'\n'* && -d "$p" ]] || return 1
    if git -C "$p" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        echo "Build material must be outside Git: $p" >&2
        return 1
    fi
    printf '%s\n' "$p"
}
empty() { [[ -z $(ls -A -- "$1") ]] || { echo "Expected an empty directory: $1" >&2; exit 1; }; }

prepare_inside() {
    [[ -d /emsdk && -d /bootstrap && $# == 2 ]]
    # No host packages are installed. Apt checks hashes from the signed snapshot.
    export DEBIAN_FRONTEND=noninteractive PIP_CONFIG_FILE=/dev/null
    mkdir /bootstrap/debs /bootstrap/wheels
    cat > /tmp/images-snapshot.sources <<EOF
Types: deb
URIs: $UBUNTU_SNAPSHOT
Suites: noble noble-updates noble-security
Components: main universe
Architectures: amd64
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
Check-Valid-Until: no
EOF
    local options=(-o Dir::Etc::sourcelist=/tmp/images-snapshot.sources -o Dir::Etc::sourceparts=-)
    apt-get "${options[@]}" update -qq
    apt-get "${options[@]}" -o Dir::Cache::archives=/bootstrap/debs -y --no-install-recommends \
        --download-only install "${APT_PACKAGES[@]}"
    pip3 --isolated download --no-deps --no-index --require-hashes --dest /bootstrap/wheels -r "$here/wheels.txt"
    cd /bootstrap
    sha256sum debs/*.deb wheels/*.whl > SHA256SUMS
    chown -R "${1}:${2}" /bootstrap
}

run_inside() {
    [[ -d /emsdk && -d /pack/source && -d /receipts && -d /bootstrap && $# == 3 ]]
    local uid=$1 gid=$2; shift 2
    export DEBIAN_FRONTEND=noninteractive PIP_CONFIG_FILE=/dev/null
    (cd /bootstrap && sha256sum --strict -c SHA256SUMS)
    cp /bootstrap/SHA256SUMS /receipts/toolchain-downloads.sha256
    chown "${uid}:${gid}" /receipts/toolchain-downloads.sha256
    # Let APT stage the verified local archives (it cannot do so with
    # --no-download). No indexes, sources, or network are available here.
    mkdir /tmp/images-offline-apt-lists
    apt-get -o Dir::Etc::sourcelist=/dev/null -o Dir::Etc::sourceparts=- \
        -o Dir::State::lists=/tmp/images-offline-apt-lists -y --no-install-recommends \
        install /bootstrap/debs/*.deb
    # Verify both the preparer's download and the offline files against the wheel lock.
    awk '/^[a-z]/ { n=split($3, path, "/"); print substr($4, 15) "  " path[n] }' "$here/wheels.txt" \
        | (cd /bootstrap/wheels && sha256sum --strict -c -)
    pip3 --isolated install --break-system-packages --no-index --no-deps /bootstrap/wheels/*.whl
    for spec in "${APT_PACKAGES[@]}"; do
        [[ $(dpkg-query -W -f='${Version}' "${spec%=*}") == "${spec#*=}" ]]
    done
    {
        printf 'image=%s\nplatform=%s\nsnapshot=%s\n' "$IMAGE" "$PLATFORM" "$UBUNTU_SNAPSHOT"
        emcc --version
        cmake --version
        meson --version
        ninja --version
        node --version
        dpkg-query -W -f='${binary:Package}=${Version}\n' | LC_ALL=C sort
    } > /receipts/toolchain.txt
    chown "${uid}:${gid}" /receipts/toolchain.txt
    mkdir /tmp/images-home /tmp/images-emcache
    chown "${uid}:${gid}" /tmp/{images-home,images-emcache}
    # Preserve the SDK's pre-seeded cache if present. Any further compilation stays local.
    if [[ -d /emsdk/upstream/emscripten/cache ]]; then
        cp -a /emsdk/upstream/emscripten/cache/. /tmp/images-emcache/
        chown -R "${uid}:${gid}" /tmp/images-emcache
    fi
    HOME=/tmp/images-home EM_CACHE=/tmp/images-emcache \
        exec setpriv --reuid "$uid" --regid "$gid" --clear-groups --no-new-privs \
        bash /pack/build/rebuild.sh "$@"
}

case "${1:-}" in
    _prepare) shift; prepare_inside "$@"; exit ;;
    _run) shift; run_inside "$@"; exit ;;
esac

# This path is qualified on native x86_64 only. Do not silently use emulation.
[[ $(uname -m) == x86_64 ]] || { echo 'Native linux/amd64 host required for the pinned image' >&2; exit 1; }
[[ $(id -u) != 0 ]] || { echo 'Run as an unprivileged user with access to local Docker' >&2; exit 1; }
common=(--rm --platform "$PLATFORM" --cpus=2 --memory=3g --memory-swap=3g --pids-limit=384
    --security-opt=no-new-privileges --pull=never)
case "${1:-}" in
    prepare)
        [[ $# == 2 ]]; bootstrap=$(outside "$2"); empty "$bootstrap"
        docker pull --platform "$PLATFORM" "$IMAGE"
        docker run "${common[@]}" --mount "type=bind,src=$here,dst=/driver,readonly" \
            --mount "type=bind,src=$bootstrap,dst=/bootstrap" \
            "$IMAGE" /bin/bash /driver/container.sh _prepare "$(id -u)" "$(id -g)"
        ;;
    run)
        [[ $# -ge 5 && $# -le 6 ]]; bootstrap=$(outside "$2"); pack=$(outside "$3"); receipts=$(outside "$4"); empty "$receipts"
        [[ -s "$pack/build/rebuild.sh" && -s "$bootstrap/SHA256SUMS" ]]
        if [[ $5 == baseline && $# == 5 ]]; then
            args=(baseline); mounts=()
        elif [[ $5 != baseline && $# == 6 ]]; then
            edits=$(outside "$6"); mounts=(--mount "type=bind,src=$edits,dst=/edits,readonly"); args=("$5")
        else
            exit 2
        fi
        docker run "${common[@]}" --network=none --mount "type=bind,src=$bootstrap,dst=/bootstrap,readonly" \
            --mount "type=bind,src=$pack,dst=/pack,readonly" --mount "type=bind,src=$receipts,dst=/receipts" \
            "${mounts[@]}" "$IMAGE" /bin/bash /pack/build/container.sh _run "$(id -u)" "$(id -g)" "${args[@]}"
        ;;
    *) echo "Usage: $0 prepare BOOTSTRAP | run BOOTSTRAP PACK OUTPUT baseline | run BOOTSTRAP PACK OUTPUT COMPONENT EDITS" >&2; exit 2 ;;
esac
