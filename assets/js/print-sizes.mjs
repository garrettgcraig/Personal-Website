// Which print sizes suit a photo. Shared by the photography pages and the
// checkout function (netlify/lib/prints.mjs) so both always agree.

// Everything here is sold at 2:3. A photo of another shape is printed whole
// with white borders, so its longest side may not fill the paper.
export function needsBorder(photo) {
	if (!photo.width || !photo.height) return false;
	const ratio = Math.max(photo.width, photo.height) / Math.min(photo.width, photo.height);
	return Math.abs(ratio - 1.5) > 0.03;
}

// The sizes a photo has enough pixels for. print_px is the longest side of the
// file on Flickr, after any cropping. Each size in data/prints.json sets its own
// min_ppi: small prints are held close, so they need more detail than large ones.
// A photo whose pixel size is unknown isn't sold.
export function sizesFor(photo, options) {
	return options.sizes.filter((size) => (photo.print_px || 0) / Math.max(...size.inches) >= size.min_ppi);
}

// "16 × 24 in", turned to match an upright photo.
export function sizeName(size, photo) {
	const [short, long] = size.inches;
	return (photo.height > photo.width ? `${short} × ${long}` : `${long} × ${short}`) + ' in';
}
