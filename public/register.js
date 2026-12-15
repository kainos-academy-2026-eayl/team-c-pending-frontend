const password = document.querySelector("#password");
const criteria = document.querySelector("#password-criteria");
const email = document.querySelector("#email");
const errors = document.querySelector("#registration-errors");
const errorList = document.querySelector("#registration-error-list");
const checks = {
	length: (value) => value.length >= 8,
	upper: (value) => /[A-Z]/.test(value),
	lower: (value) => /[a-z]/.test(value),
	number: (value) => /[0-9]/.test(value),
	special: (value) => /[^A-Za-z0-9]/.test(value),
};

criteria.classList.add("is-hidden");
password.addEventListener("focus", () => {
	criteria.classList.remove("is-hidden");
	for (const box of criteria.querySelectorAll("input[data-criterion]")) {
		box.hidden = true;
	}
});
password.addEventListener("blur", () => {
	for (const box of criteria.querySelectorAll("input[data-criterion]")) {
		box.checked = checks[box.dataset.criterion](password.value);
		box.hidden = false;
	}
});

const emailMessage = "Enter a valid email address";
function setEmailError(message) {
	for (const item of errorList.querySelectorAll("li")) {
		if (item.textContent === emailMessage) item.remove();
	}
	if (message) {
		const item = document.createElement("li");
		item.textContent = message;
		errorList.prepend(item);
	}
	errors.hidden = !errorList.children.length;
}
email.addEventListener("input", () => {
	setEmailError("");
});
email.addEventListener("blur", () => {
	setEmailError(!email.value || !email.validity.valid ? emailMessage : "");
});
