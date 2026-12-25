// Which print sizes suit a photo. Shared by the photography pages and the
// checkout function (netlify/lib/prints.mjs) so both always agree.

// Everything here is sold at 2:3. A photo of another shape is printed whole
// with white borders, so its longest side may not fill the paper.
export function needsBorder(photo) {
	if (!photo.width || !photo.height) return false;
	const ratio = Math.max(photo.width, photo.height) / Math.min(photo.width, photo.height);
	return Math.abs(ratio - 1.5) > 0.03;
}

export function sizesFor(photo, options) {
	return options.sizes.filter((size) => {
		const longest = Math.max(...size.inches);
		// Flickr doesn't always report the original's size; stay modest then.
		if (!photo.print_px) return longest <= options.unknown_max_inches;
		return photo.print_px / longest >= options.min_ppi;
	});
}

// "16 × 24 in", turned to match an upright photo.
export function sizeName(size, photo) {
	const [short, long] = size.inches;
	return (photo.height > photo.width ? `${short} × ${long}` : `${long} × ${short}`) + ' in';
}
