// The site follows the device's light or dark setting. There is no toggle.
(function() {
	var root = document.documentElement;
	var query = window.matchMedia('(prefers-color-scheme: dark)');

	// Older versions of the site saved a choice here. Clear it so it can't linger.
	try { localStorage.removeItem('theme-preference'); } catch (e) {}

	function apply() {
		if (!document.body) return false;
		document.body.classList.toggle('dark-mode', query.matches);
		root.classList.remove('dark-mode-preload');
		return true;
	}

	// This runs in <head>, before <body> exists. The dark styles hang off
	// body.dark-mode, so add that class the moment the parser creates <body>.
	// Waiting for DOMContentLoaded lets the browser paint a light page first.
	if (!apply()) {
		if (query.matches) root.classList.add('dark-mode-preload');
		var observer = new MutationObserver(function() {
			if (apply()) observer.disconnect();
		});
		observer.observe(root, { childList: true });
	}

	// Follow the device if it changes while the page is open. Safari before 14 has no addEventListener here.
	if (query.addEventListener) query.addEventListener('change', apply);
	else query.addListener(apply);
})();
