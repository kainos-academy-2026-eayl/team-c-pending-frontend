const cancelForm = document.getElementById("cancel-checkout-form");
if (cancelForm instanceof HTMLFormElement) {
	cancelForm.requestSubmit();
}
