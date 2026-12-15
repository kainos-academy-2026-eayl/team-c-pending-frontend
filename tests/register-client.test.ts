import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync("public/register.js", "utf8");

function setup() {
	const handlers: Record<string, (event?: unknown) => unknown> = {};
	const boxes = ["length", "upper", "lower", "number", "special"].map(
		(criterion) => ({ dataset: { criterion }, checked: false, hidden: true }),
	);
	const password = {
		value: "",
		addEventListener: (event: string, handler: () => void) => {
			handlers[`password:${event}`] = handler;
		},
	};
	const email = {
		value: "",
		validity: { valid: true },
		addEventListener: (event: string, handler: () => void) => {
			handlers[`email:${event}`] = handler;
		},
	};
	const items: { textContent: string; remove: () => void }[] = [];
	const errorList = {
		get children() {
			return items;
		},
		querySelectorAll: () => [...items],
		prepend: (item: { textContent: string; remove: () => void }) =>
			items.unshift(item),
	};
	const errors = { hidden: true };
	const criteria = {
		classList: { add: vi.fn(), remove: vi.fn() },
		querySelectorAll: () => boxes,
	};
	const fetch = vi.fn();
	const document = {
		querySelector: (selector: string) =>
			({
				"#password": password,
				"#password-criteria": criteria,
				"#email": email,
				"#registration-errors": errors,
				"#registration-error-list": errorList,
				'input[name="_csrf"]': { value: "token" },
			})[selector],
		createElement: () => {
			const item = {
				textContent: "",
				remove: () => items.splice(items.indexOf(item), 1),
			};
			return item;
		},
	};
	runInNewContext(script, {
		document,
		fetch,
		TextEncoder,
		URLSearchParams,
		console,
	});
	return { handlers, boxes, password, email, fetch, items, errors };
}

describe("registration browser behavior", () => {
	it("shows no checkboxes while typing and checks criteria on blur", () => {
		const { handlers, boxes, password } = setup();
		password.value = "Example1";
		handlers["password:focus"]?.();
		expect(boxes.every((box) => box.hidden)).toBe(true);
		handlers["password:blur"]?.();
		expect(boxes.every((box) => !box.hidden)).toBe(true);
		expect(
			boxes.find((box) => box.dataset.criterion === "special")?.checked,
		).toBe(false);
		expect(
			boxes.find((box) => box.dataset.criterion === "number")?.checked,
		).toBe(true);
		handlers["password:focus"]?.();
		expect(boxes.every((box) => box.hidden)).toBe(true);
	});

	it("validates email format on blur without checking account existence", () => {
		const { handlers, email, fetch, items, errors } = setup();
		email.value = "person@example.test";
		handlers["email:blur"]?.();
		expect(fetch).not.toHaveBeenCalled();
		expect(items).toHaveLength(0);
		expect(errors.hidden).toBe(true);
		email.validity.valid = false;
		handlers["email:blur"]?.();
		expect(items[0]?.textContent).toBe("Enter a valid email address");
		expect(errors.hidden).toBe(false);
	});
});
