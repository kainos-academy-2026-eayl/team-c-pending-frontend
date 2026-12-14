import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const checkoutID = "9ac7a0a9-9b2b-4dd1-88d5-5c0dbff06a34";
const script = readFileSync("public/checkout.js", "utf8");

function setup(path = "/basket") {
	const handlers: Record<string, (event: never) => Promise<void> | void> = {};
	const fetch = vi.fn();
	const location = {
		origin: "http://localhost:3001",
		pathname: path,
		search: "",
		assign: vi.fn(),
		replace: vi.fn(),
		reload: vi.fn(),
	};
	class Form {
		action: string;
		button = { disabled: false };
		constructor(action: string) {
			this.action = `http://localhost:3001${action}`;
		}
		querySelector() {
			return this.button;
		}
	}
	class FormData {
		[Symbol.iterator]() {
			return [["checkoutID", checkoutID]][Symbol.iterator]();
		}
	}
	const document = {
		addEventListener: (name: string, handler: (event: never) => void) => {
			handlers[name] = handler;
		},
		querySelector: () => ({ content: "csrf" }),
	};
	const window = {
		addEventListener: (name: string, handler: (event: never) => void) => {
			handlers[name] = handler;
		},
	};
	const sessionStorage = {
		getItem: vi.fn(() => checkoutID),
		setItem: vi.fn(),
		removeItem: vi.fn(),
	};
	runInNewContext(script, {
		document,
		window,
		location,
		sessionStorage,
		fetch,
		HTMLFormElement: Form,
		FormData,
		URL,
		URLSearchParams,
		console,
	});
	return { handlers, fetch, location, sessionStorage, Form };
}

describe("checkout browser recovery", () => {
	it.each(["/basket", "/account", "/confirmation", "/checkout/cancel"])(
		"does not cancel copied checkout state when visiting %s",
		async (path) => {
			const { handlers, fetch, location, sessionStorage } = setup(path);
			expect(handlers.pageshow).toBeTypeOf("function");
			await handlers.pageshow?.({ persisted: false } as never);
			expect(fetch).not.toHaveBeenCalled();
			expect(location.replace).not.toHaveBeenCalled();
			expect(sessionStorage.getItem).not.toHaveBeenCalled();
		},
	);

	it("reloads a cached page without cancelling a copied checkout", async () => {
		const { handlers, fetch, location } = setup();
		expect(handlers.pageshow).toBeTypeOf("function");
		await handlers.pageshow?.({ persisted: true } as never);
		expect(location.reload).toHaveBeenCalledOnce();
		expect(fetch).not.toHaveBeenCalled();
		await handlers.pageshow?.({ persisted: false } as never);
		expect(fetch).not.toHaveBeenCalled();
	});

	it.each([
		["/checkout", "https://checkout.stripe.com/pay/test"],
		["/checkout/resume", "https://checkout.stripe.com/pay/test"],
		["/checkout/cancel", "/basket"],
	])(
		"submits an explicit %s action without session storage",
		async (action, url) => {
			const { handlers, fetch, location, sessionStorage, Form } = setup();
			sessionStorage.setItem.mockImplementation(() => {
				throw new Error("storage unavailable");
			});
			fetch.mockResolvedValue(Response.json({ url, checkoutID }));
			const form = new Form(action);
			const preventDefault = vi.fn();
			expect(handlers.submit).toBeTypeOf("function");
			await handlers.submit?.({ target: form, preventDefault } as never);
			expect(preventDefault).toHaveBeenCalledOnce();
			expect(fetch).toHaveBeenCalledOnce();
			expect(fetch.mock.calls[0]?.[0]).toBe(action);
			expect(fetch.mock.calls[0]?.[1].body.get("checkoutID")).toBe(checkoutID);
			expect(fetch.mock.calls[0]?.[1].body.get("_csrf")).toBe("csrf");
			expect(location.assign).toHaveBeenCalledWith(
				new URL(url, location.origin),
			);
			expect(sessionStorage.setItem).not.toHaveBeenCalled();
		},
	);
});
