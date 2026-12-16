const googleReturnLink = document.getElementById("google-return-link");
if (googleReturnLink instanceof HTMLAnchorElement) {
	window.location.replace(googleReturnLink.href);
}
