.PHONY: build build-patch build-minor build-major
.NOTPARALLEL:

build build-patch build-minor build-major:
	sh scripts/build.sh $@
