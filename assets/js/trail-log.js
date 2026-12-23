// Trips page: region filters over the photo cards, and a map of every trip
// that follows the filter. The cards are already in the page; without this
// script they still work as plain links.
(function () {
	'use strict';

	var browse = document.getElementById('trail-browse');
	if (!browse) return;

	var LEAFLET = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet';
	var PIN = 46;

	var root = document.documentElement;
	var bar = document.getElementById('trail-filters');
	var grid = document.getElementById('trip-grid');
	var status = document.getElementById('trail-status');
	var panel = document.getElementById('trail-overview');
	var toggle = document.getElementById('trail-map-toggle');
	var pills = Array.prototype.slice.call(bar.querySelectorAll('button'));
	var wide = window.matchMedia('(min-width: 1000px)');
	var stillness = window.matchMedia('(prefers-reduced-motion: reduce)');

	var trips = Array.prototype.map.call(grid.children, function (card) {
		var text = function (name) { return card.querySelector('.trip-card-' + name).textContent; };
		return {
			slug: card.getAttribute('data-trip'),
			region: card.getAttribute('data-region'),
			card: card,
			url: card.querySelector('a').getAttribute('href'),
			cover: card.querySelector('img').getAttribute('src'),
			title: text('title'),
			detail: text('date') + ' · ' + text('meta')
		};
	});
	var region = '';

	// ── Filters ──────────────────────────────────────────────────────
	function visibleTrips() {
		return trips.filter(function (trip) { return !region || trip.region === region; });
	}

	function regionFromAddress() {
		var name = location.hash.slice(1);
		return pills.some(function (pill) { return pill.getAttribute('data-region') === name; }) ? name : '';
	}

	function applyFilter() {
		trips.forEach(function (trip) { trip.card.hidden = Boolean(region) && trip.region !== region; });
		pills.forEach(function (pill) {
			pill.setAttribute('aria-pressed', String(pill.getAttribute('data-region') === region));
		});
	}

	function setRegion(name, animate) {
		region = name;
		var count = visibleTrips().length;
		if (animate && document.startViewTransition && !stillness.matches) {
			// Named only for the length of the change: each card slides to its new place.
			trips.forEach(function (trip) { trip.card.style.viewTransitionName = 'trip-' + trip.slug; });
			document.startViewTransition(applyFilter).finished.then(function () {
				trips.forEach(function (trip) { trip.card.style.viewTransitionName = ''; });
			});
		} else {
			applyFilter();
		}
		status.textContent = 'Showing ' + count + (count === 1 ? ' trip' : ' trips');
		showTripsOnMap();
	}

	pills.forEach(function (pill) {
		pill.addEventListener('click', function () {
			var name = pill.getAttribute('data-region');
			if (name === region) return;
			history.replaceState(null, '', name ? '#' + name : location.pathname + location.search);
			setRegion(name, true);
			var list = pill.parentNode.parentNode;
			list.scrollTo({ left: pill.parentNode.offsetLeft - (list.clientWidth - pill.offsetWidth) / 2, behavior: stillness.matches ? 'auto' : 'smooth' });
			backToTop();
		});
	});

	window.addEventListener('hashchange', function () { setRegion(regionFromAddress(), true); });

	function backToTop() {
		// Once the bar sticks, its own offsetTop follows the scroll.
		var hero = document.querySelector('.trail-hero');
		var top = hero.offsetTop + hero.offsetHeight - navHeight();
		if (window.scrollY > top) window.scrollTo({ top: top });
	}

	// ── Sizes the sticky pieces share ────────────────────────────────
	function navHeight() {
		var nav = document.querySelector('.site-nav');
		return nav && getComputedStyle(nav).position === 'sticky' ? nav.offsetHeight : 0;
	}

	function measure() {
		root.style.setProperty('--nav-height', navHeight() + 'px');
		root.style.setProperty('--bar-height', bar.offsetHeight + 'px');
		if (map) map.invalidateSize();
	}

	// ── Map ──────────────────────────────────────────────────────────
	var map = null;
	var loading = null;
	var pins = [];

	function loadLeaflet() {
		if (window.L) return Promise.resolve();
		var style = document.createElement('link');
		style.rel = 'stylesheet';
		style.href = LEAFLET + '.css';
		var styled = new Promise(function (resolve, reject) { style.onload = resolve; style.onerror = reject; });
		// Ahead of the site's own styles, which adjust it.
		document.head.insertBefore(style, document.head.querySelector('link[rel="stylesheet"]'));
		return Promise.all([styled, new Promise(function (resolve, reject) {
			var script = document.createElement('script');
			script.src = LEAFLET + '.js';
			script.onload = resolve;
			script.onerror = reject;
			document.head.appendChild(script);
		})]);
	}

	function startMap() {
		if (loading) return loading;
		loading = Promise.all([
			fetch('data/trail-routes.json').then(function (response) {
				if (!response.ok) throw new Error('trail-routes.json returned ' + response.status);
				return response.json();
			}),
			loadLeaflet()
		]).then(function (results) { drawMap(results[0]); });
		loading.catch(function () {
			// No map: the cards take the full width.
			panel.hidden = true;
			toggle.hidden = true;
			browse.classList.remove('has-map', 'is-map');
		});
		return loading;
	}

	function drawMap(routes) {
		map = L.map('trail-overview-map', { scrollWheelZoom: true, zoomSnap: 0.5, minZoom: 3 });
		map.attributionControl.setPrefix(false).setPosition('bottomleft'); // clear of the dark mode button
		L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', {
			maxZoom: 17, attribution: 'Map &copy; Esri and contributors'
		}).addTo(map);
		trips.forEach(function (trip) {
			if (!routes[trip.slug]) return;
			trip.line = L.polyline(routes[trip.slug], { color: '#A65A3C', weight: 3, opacity: 0.9 });
			trip.line.on('click', function (event) { openPopup([trip], event.latlng); });
			trip.bounds = trip.line.getBounds();
			trip.center = trip.bounds.getCenter();
		});
		map.on('zoomend', drawPins);
		showTripsOnMap();
	}

	function fitOptions() {
		return { padding: [PIN, PIN], maxZoom: 12, animate: !stillness.matches };
	}

	function boundsOf(list) {
		return list.reduce(function (all, trip) { return all.extend(trip.bounds); }, L.latLngBounds([]));
	}

	function showTripsOnMap() {
		if (!map || !panel.offsetWidth) return;
		map.closePopup();
		var shown = visibleTrips().filter(function (trip) { return trip.line; });
		trips.forEach(function (trip) {
			if (trip.line) trip.line[shown.indexOf(trip) === -1 ? 'remove' : 'addTo'](map);
		});
		map.fitBounds(boundsOf(shown), fitOptions());
		drawPins();
	}

	// Trips whose pins would overlap at this zoom share one pin.
	function groupTrips(list, zoom) {
		var groups = list.map(function (trip) { return { point: map.project(trip.center, zoom), trips: [trip] }; });
		for (var i = 0; i < groups.length; i++) {
			for (var j = i + 1; j < groups.length; j++) {
				var a = groups[i], b = groups[j];
				if (a.point.distanceTo(b.point) >= PIN) continue;
				var total = a.trips.length + b.trips.length;
				a.point = a.point.multiplyBy(a.trips.length).add(b.point.multiplyBy(b.trips.length)).divideBy(total);
				a.trips = a.trips.concat(b.trips);
				groups.splice(j, 1);
				i = -1; // the merged pin moved, so compare everything again
				break;
			}
		}
		return groups;
	}

	function drawPins() {
		pins.forEach(function (pin) { pin.marker.remove(); });
		var shown = visibleTrips().filter(function (trip) { return trip.line; });
		pins = groupTrips(shown, map.getZoom()).map(function (group) {
			var list = group.trips;
			var icon = L.divIcon({
				className: 'trip-pin',
				iconSize: [PIN, PIN],
				html: list.length > 1 ? '<b>' + list.length + '</b>' : ''
			});
			var name = list.length > 1 ? list.length + ' trips near ' + list[0].title : list[0].title;
			var marker = L.marker(map.unproject(group.point, map.getZoom()), { icon: icon, title: name, alt: name }).addTo(map);
			marker.getElement().style.backgroundImage = 'url("' + list[0].cover + '")';
			marker.on('click', function () { openPins(list, marker.getLatLng()); });
			return { marker: marker, trips: list };
		});
	}

	function openPins(list, where) {
		if (list.length > 1) {
			var bounds = boundsOf(list);
			var zoom = Math.min(map.getBoundsZoom(bounds, false, L.point(PIN * 2, PIN * 2)), 12);
			if (groupTrips(list, zoom).length > 1) {
				map.fitBounds(bounds, fitOptions());
				return;
			}
		}
		openPopup(list, where);
	}

	function openPopup(list, where) {
		var box = document.createElement('div');
		list.forEach(function (trip) {
			var link = document.createElement('a');
			var title = document.createElement('strong');
			link.href = trip.url;
			title.textContent = trip.title;
			link.appendChild(title);
			link.appendChild(document.createTextNode(trip.detail));
			box.appendChild(link);
		});
		L.popup({ offset: [0, -PIN / 3] }).setLatLng(where).setContent(box).openOn(map);
	}

	function highlight(trip, on) {
		if (!map || !trip.line) return;
		trip.line.setStyle(on ? { color: '#D3A43B', weight: 6 } : { color: '#A65A3C', weight: 3 });
		pins.forEach(function (pin) {
			if (pin.trips.indexOf(trip) !== -1) pin.marker.getElement().classList.toggle('is-active', on);
		});
	}

	trips.forEach(function (trip) {
		['mouseenter', 'focusin'].forEach(function (name) {
			trip.card.addEventListener(name, function () { highlight(trip, true); });
		});
		['mouseleave', 'focusout'].forEach(function (name) {
			trip.card.addEventListener(name, function () { highlight(trip, false); });
		});
	});

	// ── Narrow screens switch between the cards and the map ──────────
	function showMap(on) {
		browse.classList.toggle('is-map', on);
		toggle.textContent = on ? 'List' : 'Map';
		toggle.setAttribute('aria-expanded', String(on));
		backToTop();
		if (!on) return;
		startMap().then(function () { map.invalidateSize(); showTripsOnMap(); }, function () {});
	}

	toggle.addEventListener('click', function () { showMap(!browse.classList.contains('is-map')); });

	function arrange() {
		if (!wide.matches) return;
		if (map) { map.invalidateSize(); showTripsOnMap(); }
		else startMap().catch(function () {});
	}

	bar.hidden = false;
	panel.hidden = false;
	toggle.hidden = false;
	browse.classList.add('has-map');
	measure();
	new ResizeObserver(measure).observe(document.body);
	if (regionFromAddress()) setRegion(regionFromAddress(), false);
	wide.addEventListener('change', arrange);
	arrange();
})();
