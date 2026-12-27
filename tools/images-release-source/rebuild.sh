#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Offline driver, run only in the disposable, pinned build container.
set -euo pipefail

mode=${1:?expected a build mode}
case "$mode" in baseline|de265|glib|heif|lqr|raw|all) ;; *) echo "Unknown mode: $mode" >&2; exit 2 ;; esac
[[ $# == 1 && -d /pack/source && -d /receipts && -d /emsdk ]]
[[ ! -e /tmp/dependencies && ! -e /tmp/ImageMagick ]]
export LC_ALL=C.UTF-8 TZ=UTC
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE SOURCE_DATE_EPOCH
export GIT_CEILING_DIRECTORIES=/tmp
umask 022

work=/tmp/images-codec-work
sdk=/tmp/dependencies
mkdir "$work" "$sdk"
cd "$work"
[[ ! -d .git ]]
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo 'Native build must run outside Git for ImageMagick version metadata' >&2
    exit 1
fi

# Keep the entire object SDK. Install the newly built libraries and headers over it.
unzip -q /pack/objects/wasm-x86-static.zip -d "$sdk"
(cd "$sdk/lib" && sha256sum -- *.a) > /receipts/sdk-original.sha256
export CC=emcc CXX=em++ AR=emar RANLIB=emranlib
export PKG_CONFIG_PATH="$sdk/lib/pkgconfig" EM_PKG_CONFIG_PATH="$sdk/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$sdk/lib/pkgconfig" EM_PKG_CONFIG_LIBDIR="$sdk/lib/pkgconfig"
export CPPFLAGS="-I$sdk/include" LDFLAGS="-L$sdk/lib"
export CMAKE_PREFIX_PATH="$sdk"
flags='-O3 -fPIC -DNDEBUG -m32'

source_copy() {
    local name=$1 dir=/pack/source/$1
    if [[ -d /edits/$name && ( $mode == "$name" || $mode == all ) ]]; then dir=/edits/$name; fi
    cp -a -- "$dir" "$work/$name"
    chmod -R u+rwX -- "$work/$name"
}

cmake_library() {
    local name=$1; shift
    source_copy "$name"
    emcmake cmake -S "$work/$name" -B "$work/build-$name" -G 'Unix Makefiles' \
        -DCMAKE_INSTALL_PREFIX="$sdk" -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_FIND_ROOT_PATH="$sdk" \
        -DBUILD_SHARED_LIBS=OFF -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_C_FLAGS="$flags" -DCMAKE_CXX_FLAGS="$flags" "$@"
    cmake --build "$work/build-$name" --parallel 2 --target install
}

cmake_library openjph -DOJPH_BUILD_EXECUTABLES=OFF -DOJPH_DISABLE_SIMD=ON
if grep -aqF simd128 "$sdk/lib/libopenjph.a"; then
    echo 'OpenJPH archive advertises SIMD128' >&2; exit 1
fi
if [[ $mode == de265 || $mode == all ]]; then
    cmake_library de265 -DENABLE_DECODER=OFF
fi
# Rebuild libheif against changed de265 headers too.
if [[ $mode == heif || $mode == de265 || $mode == all ]]; then
    cmake_library heif -DENABLE_MULTITHREADING_SUPPORT=OFF -DWITH_EXAMPLES=OFF -DBUILD_TESTING=OFF \
        -DENABLE_PLUGIN_LOADING=OFF -DWITH_JPEG_DECODER=OFF -DWITH_JPEG_ENCODER=OFF
fi
if [[ $mode == glib || $mode == all ]]; then
    source_copy glib
    # The fork tracks some generated platform headers; use the Meson cross outputs instead.
    (cd glib && rm -f gio/{gioenumtypes.c,gioenumtypes.h,gnetworking.h} glib/{config.h,glibconfig.h,gnulib/gnulib_math.h} \
        gmodule/gmoduleconf.h gobject/glib-enumtypes.h)
    CFLAGS="$flags" meson setup "$work/build-glib" "$work/glib" --cross-file /pack/build/glib.cross \
        --prefix "$sdk" --libdir lib --buildtype release --default-library static \
        -Dselinux=disabled -Dxattr=false -Dlibmount=disabled -Dnls=disabled -Dinternal_pcre=true \
        -Dgtk_doc=false -Dman=false --wrap-mode=nodownload
    meson compile -C "$work/build-glib" -j 2
    meson install -C "$work/build-glib" --no-rebuild
    chmod u+x "$sdk/bin/"{glib-genmarshal,glib-mkenums}
    export PATH="$sdk/bin:$PATH"
fi
if [[ $mode == glib || $mode == lqr || $mode == all ]]; then
    source_copy lqr
    mkdir -p "$sdk/include/lqr-1/lqr"
    (
        cd lqr
        autoreconf -fi
        CFLAGS="$flags" emconfigure ./configure --host=wasm32-unknown-emscripten --prefix="$sdk" --disable-shared
        emmake make -j2 install
    )
fi
if [[ $mode == raw || $mode == all ]]; then
    source_copy raw
    (
        cd raw
        chmod u+x version.sh shlib-version.sh
        autoreconf -fi
        CFLAGS="$flags" CXXFLAGS="$flags" emconfigure ./configure --host=wasm32-unknown-emscripten \
            --prefix="$sdk" --disable-shared --disable-examples --disable-openmp --disable-jasper
        emmake make -j2 install
    )
fi
(cd "$sdk/lib" && sha256sum -- *.a) > /receipts/sdk-selected.sha256

source_copy imagemagick
source_copy magick-native
export CFLAGS='-O3 -Wall -DNDEBUG -m32' CXXFLAGS='-O3 -Wall -DNDEBUG -m32'
# Autoconf reads this mtime outside Git. It is the pinned fork's release date,
# independent of the timestamps used to make the source pack deterministic.
release_epoch=$(python3 -c 'import json; print(json.load(open("/pack/build/inputs.json"))["image_magick_release_metadata"]["version_m4_mtime"])')
(
    cd imagemagick
    touch -d "@$release_epoch" m4/version.m4
    autoreconf -fi
    emconfigure ./configure --host=wasm32-unknown-emscripten --prefix=/tmp/ImageMagick \
        --disable-shared --enable-static --disable-opencl --disable-dpc --disable-assert --disable-deprecated \
        --enable-delegate-build --without-magick-plus-plus --without-utilities --disable-docs --without-x \
        --without-perl --without-python --with-rsvg --with-jxl --with-quantum-depth=8 --enable-hdri=no \
        --disable-openmp --without-threads --without-lzma
    emmake make -j2 install
    installed=/tmp/ImageMagick/include/ImageMagick-7
    install -m 644 MagickCore/*-private.h "$installed/MagickCore/"
    install -d "$installed/coders"
    install -m 644 coders/*-private.h "$installed/coders/"
    cp config.log /receipts/imagemagick-config.log
)

native="$work/magick-native/src/Magick.Native"
trace=()
if [[ $mode != baseline ]]; then
    trace=(-DCMAKE_EXE_LINKER_FLAGS=-Wl,--why-extract=/receipts/why-extract.tsv)
fi
emcmake cmake -S "$native" -B "$native/Q8" -G 'Unix Makefiles' \
    -DDEPTH=8 -DHDRI_ENABLE=0 -DOPENMP=OFF -DQUANTUM_NAME=Q8 -DLIBRARY_NAME=magick \
    -DPLATFORM=WASM -DARCHITECTURE=x86 -DCMAKE_BUILD_TYPE=Release "${trace[@]}"
cmake --build "$native/Q8" --parallel 2
cp "$native/Q8/"magick.{js,wasm} /receipts/
test -s /receipts/magick.wasm
(cd /receipts && sha256sum magick.js magick.wasm > binary.sha256)
