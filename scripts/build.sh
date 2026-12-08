#!/bin/sh
set -eu

build_dir=.linbpqpages-build
if ! mkdir "$build_dir"; then
    echo "No se pudo reservar $build_dir. Comprueba si hay otro build en curso." >&2
    exit 1
fi
trap 'rm -f "$build_dir/VERSION" "$build_dir/linbpqpages"; rmdir "$build_dir"' EXIT
trap 'exit 1' HUP INT TERM

if ! current=$(awk '
    NR == 1 && /^(0|[1-9][0-9]*)[.](0|[1-9][0-9]*)[.](0|[1-9][0-9]*)$/ { version = $0 }
    END {
        if (NR != 1 || version == "") exit 1
        print version
    }
' VERSION); then
    echo "VERSION debe contener una versión MAJOR.MINOR.PATCH, por ejemplo 0.1.0." >&2
    exit 1
fi

major=${current%%.*}
patch=${current##*.}
minor_and_patch=${current#*.}
minor=${minor_and_patch%.*}

case "$1" in
    build) version=$current ;;
    build-patch) version=$major.$minor.$((patch + 1)) ;;
    build-minor) version=$major.$((minor + 1)).0 ;;
    build-major) version=$((major + 1)).0.0 ;;
    *) echo "Comando de build desconocido: $1" >&2; exit 1 ;;
esac

case "$version" in
    *-*) echo "El componente de VERSION excede el rango admitido." >&2; exit 1 ;;
esac

if [ "$current" != "$version" ]; then
    printf '%s\n' "$version" > "$build_dir/VERSION"
fi

CGO_ENABLED=0 go build -buildvcs=false -trimpath \
    -ldflags="-s -w -X main.version=$version" -o "$build_dir/linbpqpages" ./cmd/linbpqpages
mv -fT "$build_dir/linbpqpages" linbpqpages

if [ "$current" != "$version" ]; then
    mv -fT "$build_dir/VERSION" VERSION
fi
