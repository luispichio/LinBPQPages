#!/bin/sh
set -eu

if ! prefix=$(git rev-parse --show-prefix 2>/dev/null) || [ -n "$prefix" ] ||
    ! revision=$(git rev-parse --short=12 HEAD 2>/dev/null); then
    echo devel
    exit 0
fi

# Solo se usan etiquetas de releases estables en la línea de primeros padres.
tags=$(git tag --list 'v*')
set --
for tag in $(printf '%s\n' "$tags" | grep -E '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'); do
    set -- "$@" --match "$tag"
done
base=
if [ "$#" -gt 0 ]; then
    base=$(git describe --tags --first-parent --abbrev=0 "$@" HEAD 2>/dev/null) || base=
fi

metadata=g$revision
changes=$(git status --porcelain --untracked-files=normal)
if [ -n "$changes" ]; then
    metadata=$metadata.dirty
fi

if [ -z "$base" ]; then
    count=$(git rev-list --first-parent --count HEAD)
    next=v0.1.0
else
    count=$(git rev-list --first-parent --count "$base..HEAD")
    if [ "$count" -eq 0 ] && [ -z "$changes" ]; then
        echo "$base"
        exit 0
    fi
    patch=${base##*.}
    next=${base%.*}.$((patch + 1))
fi

printf '%s-dev.%s+%s\n' "$next" "$count" "$metadata"
