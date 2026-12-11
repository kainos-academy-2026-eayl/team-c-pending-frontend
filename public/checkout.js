(() => {
	const storageKey = "pendingStripeCheckout";
	const checkoutID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
	let busy = false;

	function showError(error) {
		console.error("Checkout failed", error);
		let notice = document.getElementById("checkout-error");
		if (!notice) {
			notice = document.createElement("p");
			notice.id = "checkout-error";
			notice.className = "text-red-600 mb-4";
			notice.setAttribute("role", "alert");
			(document.querySelector("main") || document.body).prepend(notice);
		}
		notice.textContent = `${error instanceof Error ? error.message : "Checkout failed."} Review your basket or account to recover an unfinished checkout.`;
	}

	async function submit(action, fields) {
		const csrfToken = document.querySelector(
			'meta[name="csrf-token"]',
		)?.content;
		if (!csrfToken) throw new Error("Missing checkout security token.");
		const body = new URLSearchParams(fields);
		body.set("_csrf", csrfToken);
		const response = await fetch(action, {
			method: "POST",
			headers: {
				Accept: "application/json",
				"Content-Type": "application/x-www-form-urlencoded",
			},
			body,
		});
		if (!response.headers.get("Content-Type")?.includes("application/json")) {
			throw new Error(
				"Unable to complete checkout. Please sign in and check your order status.",
			);
		}
		const result = await response.json();
		if (!response.ok) {
			throw new Error(result.error || "Unable to complete checkout.");
		}
		const url = new URL(result.url, location.origin);
		if (
			url.origin !== location.origin &&
			!(url.protocol === "https:" && url.hostname === "checkout.stripe.com")
		) {
			throw new Error("Invalid checkout destination.");
		}
		return { ...result, url };
	}

	document.addEventListener("submit", async (event) => {
		const form = event.target;
		if (!(form instanceof HTMLFormElement)) return;
		const action = new URL(form.action).pathname;
		if (!["/checkout", "/checkout/resume", "/checkout/cancel"].includes(action))
			return;
		event.preventDefault();
		if (busy) return;
		busy = true;
		const button = form.querySelector('button[type="submit"]');
		if (button) button.disabled = true;
		try {
			try {
				sessionStorage.setItem("checkoutStorageCheck", "1");
				sessionStorage.removeItem("checkoutStorageCheck");
			} catch {
				busy = false;
				if (button) button.disabled = false;
				HTMLFormElement.prototype.submit.call(form);
				return;
			}
			const result = await submit(action, new FormData(form));
			if (result.url.origin !== location.origin) {
				if (!checkoutID.test(result.checkoutID))
					throw new Error("Invalid checkout ID.");
				sessionStorage.setItem(storageKey, result.checkoutID);
			} else {
				sessionStorage.removeItem(storageKey);
			}
			location.assign(result.url);
		} catch (error) {
			busy = false;
			if (button) button.disabled = false;
			showError(error);
		}
	});

	window.addEventListener("pageshow", async (event) => {
		if (event.persisted) {
			location.reload();
			return;
		}
		busy = false;
		try {
			const id = sessionStorage.getItem(storageKey);
			if (!id) return;
			if (!checkoutID.test(id)) throw new Error("Invalid unfinished checkout.");
			if (
				["/confirmation", "/checkout/cancel"].includes(location.pathname) &&
				new URLSearchParams(location.search).get("checkout") === id
			) {
				sessionStorage.removeItem(storageKey);
				return;
			}
			busy = true;
			const result = await submit("/checkout/cancel", { checkoutID: id });
			sessionStorage.removeItem(storageKey);
			location.replace(result.url);
		} catch (error) {
			busy = false;
			showError(error);
		}
	});
})();
