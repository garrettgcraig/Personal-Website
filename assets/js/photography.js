// Photography pages: one filterable, justified mosaic for photography.html and
// the four category pages. The filter pills are ordinary links; this script
// swaps the photos in place and keeps the address bar on the matching page.
(function () {
	'use strict';

	var root = document.querySelector('[data-photo-page]');
	if (!root) return;

	var CATEGORIES = ['wildlife', 'macro', 'landscapes', 'flora'];
	var GAP = 6;
	var HERO_INTERVAL = 7000;

	var grid = document.getElementById('photo-grid');
	var hero = document.getElementById('photo-hero');
	var heading = document.getElementById('photo-heading');
	var intro = document.getElementById('photo-intro');
	var status = document.getElementById('photo-status');
	var bar = document.getElementById('photo-bar');
	var shuffleButton = document.getElementById('photo-shuffle');
	var lightbox = document.getElementById('photo-lightbox');
	var pills = Array.prototype.slice.call(document.querySelectorAll('[data-filter]'));
	var stillness = window.matchMedia('(prefers-reduced-motion: reduce)');

	var photos = [];     // every photo once: {id, ratio, categories, favorite, ...}
	var tiles = {};      // photo id -> tile button
	var shown = [];      // photos in the current filter, in display order
	var filter = root.getAttribute('data-photo-page');
	var current = -1;    // index into `shown` while the lightbox is open

	// ── Data ─────────────────────────────────────────────────────────
	// A camera file name such as IMG_5092 is no title, so it is not shown.
	function realTitle(title) {
		title = (title || '').trim();
		return /^_?(img|mg|dsc[nf]?)[_-]?\d+$/i.test(title) ? '' : title;
	}

	// Flickr titles are mostly just the rough place. One that says no more than
	// the photo's own place is left out, so the place never shows twice.
	function ownTitle(title, place) {
		title = realTitle(title);
		return place && place.toLowerCase().indexOf(title.toLowerCase()) !== -1 ? '' : title;
	}

	// Title and place together, unless the title already names the place.
	function titleAndPlace(photo) {
		var named = photo.title && photo.place && photo.title.toLowerCase().indexOf(photo.place.toLowerCase()) !== -1;
		return [photo.title, named ? '' : photo.place].filter(Boolean);
	}

	// `places` maps a photo id to where it was taken (data/photo-places.json).
	function collect(data, places) {
		var byId = {};
		['highlights'].concat(CATEGORIES).forEach(function (album) {
			((data[album] && data[album].photos) || []).forEach(function (raw) {
				var photo = byId[raw.id];
				if (!photo) {
					photo = byId[raw.id] = {
						id: raw.id,
						title: ownTitle(raw.title, places[raw.id]),
						taken: raw.date_taken || '',
						place: places[raw.id] || '',
						ratio: (raw.width / raw.height) || 1.5,
						width: raw.width,
						height: raw.height,
						print_px: raw.print_px,
						thumb: raw.thumb_url,
						large: raw.display_url,
						flickr: raw.flickr_url,
						categories: [],
						favorite: false
					};
					photos.push(photo);
				}
				if (album === 'highlights') photo.favorite = true;
				else photo.categories.push(album);
			});
		});
	}

	function shuffle(list) {
		for (var i = list.length - 1; i > 0; i--) {
			var j = Math.floor(Math.random() * (i + 1));
			var swap = list[i];
			list[i] = list[j];
			list[j] = swap;
		}
		return list;
	}

	function matches(photo, name) {
		if (name === 'all') return true;
		if (name === 'favorites') return photo.favorite;
		return photo.categories.indexOf(name) !== -1;
	}

	// Deal the categories out in turn so a bird never sits in a run of birds.
	function interleave(list) {
		var hands = {};
		shuffle(list).forEach(function (photo) {
			var key = photo.categories[0] || 'other';
			(hands[key] = hands[key] || []).push(photo);
		});
		var keys = shuffle(Object.keys(hands));
		var out = [];
		while (out.length < list.length) {
			keys.forEach(function (key) {
				if (hands[key].length) out.push(hands[key].pop());
			});
		}
		return out;
	}

	function monthAndYear(photo) {
		var date = /^(\d{4})-(\d{2})/.exec(photo.taken);
		if (!date) return '';
		return new Date(+date[1], +date[2] - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
	}

	function describe(photo) {
		if (photo.title) return titleAndPlace(photo).join(', ');
		var kind = { wildlife: 'Wildlife', macro: 'Macro', landscapes: 'Landscape', flora: 'Flora' }[photo.categories[0]];
		var when = monthAndYear(photo);
		return (kind ? kind + ' photo' : 'Photo') + (photo.place ? ', ' + photo.place : '') + (when ? ', ' + when : '');
	}

	// ── Mosaic ───────────────────────────────────────────────────────
	function makeTile(photo) {
		var tile = document.createElement('button');
		tile.type = 'button';
		tile.className = 'photo-tile is-out';
		tile.setAttribute('aria-label', 'Open ' + describe(photo));

		var img = document.createElement('img');
		img.alt = '';
		img.loading = 'lazy';
		img.decoding = 'async';
		img.addEventListener('load', function () { tile.classList.add('is-loaded'); });
		img.addEventListener('error', function () {
			// A photo removed from Flickr leaves no hole in the mosaic.
			photos = photos.filter(function (other) { return other !== photo; });
			shown = shown.filter(function (other) { return other !== photo; });
			tile.remove();
			delete tiles[photo.id];
			layout();
		});
		// Flickr's 640px and 1024px sizes share one address apart from the suffix.
		img.srcset = photo.thumb + ' 640w, ' + photo.thumb.replace(/_z\.jpg$/, '_b.jpg') + ' 1024w';
		img.src = photo.thumb;
		tile.appendChild(img);

		var label = document.createElement('span');
		label.className = 'photo-tile-label';
		label.textContent = photo.place || photo.title || monthAndYear(photo);
		tile.appendChild(label);

		tile.addEventListener('click', function () { openLightbox(shown.indexOf(photo)); });
		tiles[photo.id] = tile;
		grid.appendChild(tile);
		return tile;
	}

	// Fill rows left to right, scaling each to the full width. Every third row
	// is taller, which gives the wall some rhythm.
	function layout() {
		var width = grid.clientWidth;
		if (!width) return;
		var base = width < 600 ? 170 : Math.min(330, Math.max(230, width / 4.6));
		var y = 0, row = [], ratios = 0, rowNumber = 0;

		function place(height) {
			var x = 0;
			row.forEach(function (photo) {
				var tile = tiles[photo.id];
				var w = photo.ratio * height;
				tile.style.width = w + 'px';
				tile.style.height = height + 'px';
				tile.style.transform = 'translate(' + x + 'px,' + y + 'px)';
				tile.firstChild.sizes = Math.ceil(w) + 'px';
				x += w + GAP;
			});
			y += height + GAP;
			row = [];
			ratios = 0;
			rowNumber++;
		}

		shown.forEach(function (photo) {
			row.push(photo);
			ratios += photo.ratio;
			var target = base * (rowNumber % 3 === 0 ? 1.45 : 1);
			var height = (width - GAP * (row.length - 1)) / ratios;
			if (height <= target) place(height);
		});
		if (row.length) place(Math.min(base * 1.2, (width - GAP * (row.length - 1)) / ratios));
		grid.style.height = Math.max(0, y - GAP) + 'px';
	}

	function render() {
		var keep = {};
		shown.forEach(function (photo) {
			keep[photo.id] = true;
			if (!tiles[photo.id]) makeTile(photo);
		});
		Object.keys(tiles).forEach(function (id) {
			var out = !keep[id];
			tiles[id].classList.toggle('is-out', out);
			tiles[id].tabIndex = out ? -1 : 0;
			if (out) tiles[id].setAttribute('aria-hidden', 'true');
			else tiles[id].removeAttribute('aria-hidden');
		});
		// Tab order follows what is on screen.
		if (!grid.contains(document.activeElement)) {
			shown.forEach(function (photo) { grid.appendChild(tiles[photo.id]); });
		}
		layout();
	}

	// ── Hero ─────────────────────────────────────────────────────────
	var heroPhotos = [], heroIndex = 0, heroTimer = null;

	function showHero(photo) {
		var slide = new Image();
		slide.alt = '';
		slide.className = 'photo-hero-slide';
		slide.onload = function () {
			var previous = hero.querySelectorAll('.photo-hero-slide');
			hero.insertBefore(slide, hero.querySelector('.photo-hero-text'));
			void slide.offsetWidth; // start the fade from transparent
			slide.classList.add('is-on');
			setTimeout(function () {
				Array.prototype.forEach.call(previous, function (old) { old.remove(); });
			}, 1500);
		};
		slide.fetchPriority = 'high';
		slide.src = photo.large;
	}

	function startHero() {
		clearInterval(heroTimer);
		var wide = photos.filter(function (photo) { return matches(photo, filter) && photo.ratio > 1.3 && photo.ratio < 2.4; });
		var best = wide.filter(function (photo) { return photo.favorite; });
		heroPhotos = shuffle(best.length > 2 ? best : wide);
		heroIndex = 0;
		if (!heroPhotos.length) return;
		showHero(heroPhotos[0]);
		if (stillness.matches || heroPhotos.length < 2) return;
		heroTimer = setInterval(function () {
			if (document.hidden || lightbox.open || window.scrollY > hero.offsetHeight) return;
			heroIndex = (heroIndex + 1) % heroPhotos.length;
			showHero(heroPhotos[heroIndex]);
		}, HERO_INTERVAL);
	}

	// ── Filters ──────────────────────────────────────────────────────
	function pillFor(name) {
		return pills.filter(function (pill) { return pill.getAttribute('data-filter') === name; })[0];
	}

	function setFilter(name) {
		var pill = pillFor(name);
		filter = name;
		pills.forEach(function (other) {
			if (other === pill) other.setAttribute('aria-current', 'page');
			else other.removeAttribute('aria-current');
		});
		var strip = pill.parentNode.parentNode;
		strip.scrollTo({ left: pill.offsetLeft - (strip.clientWidth - pill.offsetWidth) / 2, behavior: stillness.matches ? 'auto' : 'smooth' });

		heading.textContent = pill.getAttribute('data-heading');
		intro.textContent = pill.getAttribute('data-intro');
		document.title = pill.getAttribute('data-title') + ' - Garrett G. Craig';

		shown = interleave(photos.filter(function (photo) { return matches(photo, name); }));
		status.textContent = shown.length + ' photos';
		startHero(); // first, so its photo isn't queued behind the mosaic
		render();
	}

	function filterFromAddress() {
		var page = /photography-(wildlife|macro|landscapes|flora)(?:\.html)?$/.exec(location.pathname);
		if (page) return page[1];
		return location.hash === '#favorites' ? 'favorites' : 'all';
	}

	pills.forEach(function (pill) {
		pill.addEventListener('click', function (event) {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !photos.length) return;
			event.preventDefault();
			var name = pill.getAttribute('data-filter');
			if (name === filter) return;
			history.pushState(null, '', pill.getAttribute('href'));
			setFilter(name);
			// Deep in the wall, come back up to the start of the new set.
			var top = bar.parentNode.offsetTop - navHeight();
			if (window.scrollY > top) window.scrollTo({ top: top, behavior: stillness.matches ? 'auto' : 'smooth' });
		});
	});

	window.addEventListener('popstate', function () {
		if (lightbox.open) lightbox.close();
		if (photos.length && filterFromAddress() !== filter) setFilter(filterFromAddress());
	});

	shuffleButton.addEventListener('click', function () {
		shown = interleave(shown);
		render();
	});

	// ── Lightbox ─────────────────────────────────────────────────────
	var bigImage = lightbox.querySelector('.photo-lightbox-image');
	var caption = lightbox.querySelector('.photo-lightbox-caption');
	var counter = lightbox.querySelector('.photo-lightbox-count');
	var flickrLink = lightbox.querySelector('.photo-lightbox-flickr');

	// ── Prints ───────────────────────────────────────────────────────
	// "Buy a print" lives only in the opened photo, and only while the shop is
	// open (netlify/functions/prints.mjs). Nothing about prints is on the wall.
	var shop = null;       // {options, sizes} once /api/prints says it is open
	var shopAsked = false;
	var buyButton, panel;

	function make(tag, className, text) {
		var node = document.createElement(tag);
		if (className) node.className = className;
		if (text) node.textContent = text;
		return node;
	}

	function dollars(cents) {
		return '$' + (cents % 100 ? (cents / 100).toFixed(2) : cents / 100);
	}

	function openShop() {
		if (shopAsked) return;
		shopAsked = true;
		Promise.all([
			fetch('/api/prints').then(function (response) {
				if (!response.ok) throw new Error('/api/prints returned ' + response.status);
				return response.json();
			}),
			import('/assets/js/print-sizes.mjs')
		]).then(function (loaded) {
			if (!loaded[0].open) return;
			shop = { options: loaded[0].options, sizes: loaded[1] };
			buyButton = make('button', 'photo-buy', 'Buy a print');
			buyButton.type = 'button';
			buyButton.setAttribute('aria-expanded', 'false');
			buyButton.setAttribute('aria-controls', 'photo-print');
			buyButton.addEventListener('click', function () { togglePanel(panel.hidden); });
			flickrLink.parentNode.insertBefore(buyButton, flickrLink);
			panel = make('form', 'photo-print');
			panel.id = 'photo-print';
			panel.hidden = true;
			panel.setAttribute('aria-label', 'Buy a print');
			panel.addEventListener('submit', buy);
			lightbox.appendChild(panel);
			offerPrint();
		}).catch(function (error) {
			// Photos still work without the shop.
			console.error('Prints are unavailable:', error);
		});
	}

	// No button on a photo without enough pixels for even the smallest print.
	function offerPrint() {
		if (shop) buyButton.hidden = !shown[current] || !shop.sizes.sizesFor(shown[current], shop.options).length;
	}

	function togglePanel(open) {
		if (!panel) return;
		if (open) fillPanel(shown[current]);
		panel.hidden = !open;
		buyButton.setAttribute('aria-expanded', String(open));
		if (open) (panel.querySelector('input') || panel).focus();
	}

	function fillPanel(photo) {
		var options = shop.options;
		var sizes = shop.sizes.sizesFor(photo, options);
		panel.textContent = '';
		var list = make('fieldset');
		list.appendChild(make('legend', '', 'Print size'));
		sizes.forEach(function (size, i) {
			var label = make('label');
			var input = make('input');
			input.type = 'radio';
			input.name = 'size';
			input.value = size.id;
			input.checked = i === 0;
			label.appendChild(input);
			label.appendChild(make('span', '', shop.sizes.sizeName(size, photo)));
			label.appendChild(make('span', 'photo-print-price', dollars(size.price_cents)));
			list.appendChild(label);
		});
		panel.appendChild(list);
		panel.appendChild(make('p', '', options.paper + '. Shipping in the US is ' + dollars(options.shipping_cents) + '. ' + options.delivery + '.' +
			(shop.sizes.needsBorder(photo) ? ' This photo is printed whole, with white borders.' : '')));
		var go = make('button', 'photo-print-go', 'Continue to checkout');
		go.type = 'submit';
		panel.appendChild(go);
		var problem = make('p', 'photo-print-problem');
		problem.setAttribute('role', 'alert');
		panel.appendChild(problem);
	}

	function buy(event) {
		event.preventDefault();
		var go = panel.querySelector('.photo-print-go');
		var problem = panel.querySelector('.photo-print-problem');
		go.disabled = true;
		go.textContent = 'Opening checkout…';
		problem.textContent = '';
		fetch('/api/prints', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ photo: shown[current].id, size: panel.elements.size.value })
		}).then(function (response) {
			return response.json();
		}).then(function (answer) {
			if (!answer.url) throw new Error(answer.error);
			location.href = answer.url;
		}).catch(function (error) {
			go.disabled = false;
			go.textContent = 'Continue to checkout';
			problem.textContent = /[.]$/.test(error.message) ? error.message : 'Checkout didn’t open. Please try again.';
		});
	}

	// The browser's Back button can bring this page back mid-checkout.
	window.addEventListener('pageshow', function (event) {
		if (event.persisted && panel && !panel.hidden) togglePanel(true);
	});

	// Back from Stripe: ?print=ordered after paying, ?photo=<id> after canceling.
	function returnFromCheckout() {
		var query = new URLSearchParams(location.search);
		if (query.get('print') === 'ordered') {
			var thanks = make('p', 'photo-thanks', 'Thank you! Your payment went through and your print order is in.');
			thanks.setAttribute('role', 'status');
			root.insertBefore(thanks, root.firstChild);
		}
		var index = shown.findIndex(function (photo) { return photo.id === query.get('photo'); });
		if (index !== -1) openLightbox(index);
		if (query.has('print') || query.has('photo')) history.replaceState(null, '', location.pathname + location.hash);
	}

	function showPhoto(index) {
		togglePanel(false);
		current = (index + shown.length) % shown.length;
		var photo = shown[current];
		// The mosaic copy is already loaded; show it while the large one arrives.
		bigImage.src = tiles[photo.id].firstChild.currentSrc || photo.thumb;
		bigImage.alt = describe(photo);
		bigImage.style.setProperty('--ratio', photo.ratio);
		var large = new Image();
		large.onload = function () {
			if (shown[current] === photo) bigImage.src = photo.large;
		};
		large.src = photo.large;
		caption.textContent = titleAndPlace(photo).concat(monthAndYear(photo)).filter(Boolean).join(' · ');
		counter.textContent = (current + 1) + ' / ' + shown.length;
		flickrLink.href = photo.flickr;
		offerPrint();
		[1, -1].forEach(function (step) {
			new Image().src = shown[(current + step + shown.length) % shown.length].large;
		});
	}

	function openLightbox(index) {
		showPhoto(index);
		lightbox.showModal();
		openShop();
		document.documentElement.classList.add('photo-lightbox-open');
	}

	lightbox.addEventListener('close', function () {
		togglePanel(false);
		document.documentElement.classList.remove('photo-lightbox-open');
		var tile = shown[current] && tiles[shown[current].id];
		if (tile) {
			tile.focus({ preventScroll: true });
			tile.scrollIntoView({ block: 'nearest' });
		}
	});

	lightbox.addEventListener('click', function (event) {
		var action = event.target.closest('[data-action]');
		if (action) {
			var name = action.getAttribute('data-action');
			if (name === 'close') lightbox.close();
			else showPhoto(current + (name === 'next' ? 1 : -1));
		} else if (event.target.closest('.photo-print, .photo-buy')) {
			return;
		} else if (panel && !panel.hidden) {
			togglePanel(false);
		} else if (event.target !== bigImage && !event.target.closest('a')) {
			lightbox.close();
		}
	});

	lightbox.addEventListener('keydown', function (event) {
		if (event.target.closest('.photo-print')) return; // arrows pick a size there
		if (event.key === 'ArrowRight') showPhoto(current + 1);
		if (event.key === 'ArrowLeft') showPhoto(current - 1);
	});

	var touchX = null, touchY = null;
	lightbox.addEventListener('touchstart', function (event) {
		touchX = event.touches.length === 1 && !event.target.closest('.photo-print') ? event.touches[0].clientX : null;
		touchY = event.touches[0].clientY;
	}, { passive: true });
	lightbox.addEventListener('touchend', function (event) {
		if (touchX === null) return;
		var dx = event.changedTouches[0].clientX - touchX;
		var dy = event.changedTouches[0].clientY - touchY;
		touchX = null;
		if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) showPhoto(current + (dx < 0 ? 1 : -1));
		else if (dy > 90) lightbox.close();
	}, { passive: true });

	// ── Sizing ───────────────────────────────────────────────────────
	function navHeight() {
		var nav = document.querySelector('.site-nav');
		return nav ? nav.offsetHeight : 0;
	}

	var lastWidth = 0;
	new ResizeObserver(function () {
		root.style.setProperty('--nav-height', navHeight() + 'px');
		if (grid.clientWidth === lastWidth) return;
		lastWidth = grid.clientWidth;
		grid.classList.add('is-resizing'); // follow the window without animating
		layout();
		requestAnimationFrame(function () { grid.classList.remove('is-resizing'); });
	}).observe(grid);

	function getJson(url) {
		return fetch(url).then(function (response) {
			if (!response.ok) throw new Error(url + ' returned ' + response.status);
			return response.json();
		});
	}

	Promise.all([
		getJson('data/photos.json'),
		// Photos still show, without their places, if this one fails.
		getJson('data/photo-places.json').catch(function (error) {
			console.error('Could not load photo places:', error);
			return {};
		})
	])
		.then(function (loaded) {
			collect(loaded[0], loaded[1]);
			setFilter(filterFromAddress());
			returnFromCheckout();
		})
		.catch(function (error) {
			console.error('Could not load photos:', error);
			status.textContent = 'The photos didn’t load. Try refreshing the page.';
		});
})();
