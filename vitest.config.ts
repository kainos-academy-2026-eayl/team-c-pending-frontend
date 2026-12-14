import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		env: {
			CSRF_SECRET: process.env.CSRF_SECRET ?? "local-test-only-csrf-secret",
		},
	},
});
