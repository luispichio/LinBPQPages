.PHONY: build
build:
	version=$$(sh scripts/version.sh) && \
		CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.version=$$version" -o linbpqpages ./cmd/linbpqpages
