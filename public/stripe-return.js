const stripeReturnLink = document.getElementById("stripe-return-link");
if (stripeReturnLink instanceof HTMLAnchorElement) {
	window.location.replace(stripeReturnLink.href);
}
