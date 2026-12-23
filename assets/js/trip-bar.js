// Trip pages: marks the current day in the sticky bar and lands day links on
// the right heading even while photos above it are still loading.
(function () {
	'use strict';

	var bar = document.querySelector('.trip-bar');
	if (!bar) return;
	var list = bar.querySelector('.trail-pills');
	var stops = Array.prototype.map.call(list.querySelectorAll('a'), function (link) {
		return { link: link, target: document.getElementById(link.getAttribute('href').slice(1)) };
	}).filter(function (stop) { return stop.target; });
	var root = document.documentElement;
	var current = null;
	var waiting = false;

	function measure() {
		var nav = document.querySelector('.site-nav');
		var sticks = nav && getComputedStyle(nav).position === 'sticky';
		root.style.setProperty('--nav-height', (sticks ? nav.offsetHeight : 0) + 'px');
		root.style.setProperty('--bar-height', bar.offsetHeight + 'px');
	}

	function mark() {
		waiting = false;
		var line = bar.getBoundingClientRect().bottom + 40;
		var next = null;
		stops.forEach(function (stop) {
			if (stop.target.getBoundingClientRect().top <= line) next = stop;
		});
		// The last section can be too short to ever reach the top.
		if (window.innerHeight + window.scrollY >= root.scrollHeight - 2) next = stops[stops.length - 1];
		if (next === current) return;
		if (current) current.link.removeAttribute('aria-current');
		current = next;
		if (!current) return;
		current.link.setAttribute('aria-current', 'location');
		var item = current.link.parentNode;
		list.scrollTo({ left: item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2 });
	}

	function queueMark() {
		if (waiting) return;
		waiting = true;
		requestAnimationFrame(mark);
	}

	// Photos load as they near the screen and push the heading down, so hold it
	// in place until the reader moves or things settle.
	var release = null;
	function hold(target) {
		if (release) release();
		var align = function () { target.scrollIntoView(); };
		var observer = new ResizeObserver(align);
		var timer;
		var inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'];
		release = function () {
			observer.disconnect();
			clearTimeout(timer);
			inputs.forEach(function (name) { window.removeEventListener(name, release); });
			release = null;
		};
		timer = setTimeout(release, 3000);
		inputs.forEach(function (name) { window.addEventListener(name, release, { passive: true }); });
		observer.observe(document.querySelector('.trail-entry'));
		align();
	}

	stops.forEach(function (stop) {
		stop.link.addEventListener('click', function (event) {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
			event.preventDefault();
			history.replaceState(null, '', stop.link.getAttribute('href'));
			hold(stop.target);
		});
	});

	measure();
	new ResizeObserver(measure).observe(document.body);
	window.addEventListener('scroll', queueMark, { passive: true });
	window.addEventListener('resize', queueMark);
	stops.forEach(function (stop) {
		if (location.hash === stop.link.getAttribute('href')) hold(stop.target);
	});
	mark();
})();
