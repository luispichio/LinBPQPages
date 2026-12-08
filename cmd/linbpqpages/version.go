package main

import "runtime/debug"

// El Makefile fija este valor al enlazar el binario.
var version string

func buildVersion() string {
	if version != "" {
		return version
	}

	info, ok := debug.ReadBuildInfo()
	if !ok {
		return "devel"
	}
	var revision string
	var dirty bool
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision":
			revision = setting.Value
		case "vcs.modified":
			dirty = setting.Value == "true"
		}
	}
	if revision == "" {
		return "devel"
	}

	result := "devel+g" + revision[:min(len(revision), 12)]
	if dirty {
		result += ".dirty"
	}
	return result
}
