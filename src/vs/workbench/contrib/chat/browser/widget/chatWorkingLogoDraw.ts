/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/*
 * Geometry of the Atrium mark (see `resources/atrium-logo.svg`), in the master artwork's 1024 unit space:
 * an arch stroke whose crossbar makes an "A", with a skylight dot under the keystone.
 */

type Point = [number, number];
export type ChatWorkingLogoDrawBand = 'arch' | 'bar' | 'sun';

const archLeft = 342;
const archRight = 682;
const archFoot = 755;
const archSpring = 485;
const archRadius = (archRight - archLeft) / 2;
const archCenterX = archLeft + archRadius;
const archWidth = 92;
const barTop = 587;
const barHeight = 76;
const barY = barTop + barHeight / 2;
const sunX = 512;
const sunY = 472;
const sunRadius = 58;
/** Widens the reveal masks so anti-aliased mask edges never show inside the faces they clip. */
const bleed = 12;

/** Square view box that tightly frames the mark. */
export const chatWorkingLogoViewBox = '269 269 486 486';

const outerRadius = archRadius + archWidth / 2;
const innerRadius = archRadius - archWidth / 2;

function circlePath(x: number, y: number, radius: number): string {
	return `M${format(x - radius)} ${format(y)}a${format(radius)} ${format(radius)} 0 1 0 ${format(radius * 2)} 0a${format(radius)} ${format(radius)} 0 1 0 ${format(-radius * 2)} 0Z`;
}

/** Filled faces in paint order: the arch, the crossbar, and the skylight. */
export const chatWorkingLogoFacePaths = [
	`M${archLeft - archWidth / 2} ${archFoot}V${archSpring}A${outerRadius} ${outerRadius} 0 0 1 ${archRight + archWidth / 2} ${archSpring}V${archFoot}H${archRight - archWidth / 2}V${archSpring}A${innerRadius} ${innerRadius} 0 0 0 ${archLeft + archWidth / 2} ${archSpring}V${archFoot}Z`,
	`M${archLeft} ${barTop}H${archRight}V${barTop + barHeight}H${archLeft}Z`,
	circlePath(sunX, sunY, sunRadius),
] as const;

export const CHAT_WORKING_LOGO_DRAW_PAINT_ORDER: readonly ChatWorkingLogoDrawBand[] = ['arch', 'bar', 'sun'];

/** Presentation of each band's reveal mask: the arch and crossbar are revealed by a round-capped pen, the skylight by a growing disc. */
export const chatWorkingLogoDrawMaskAttributes: Readonly<Record<ChatWorkingLogoDrawBand, Readonly<Record<string, string>>>> = {
	arch: { fill: 'none', stroke: '#fff', 'stroke-width': String(archWidth + bleed), 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
	bar: { fill: 'none', stroke: '#fff', 'stroke-width': String(barHeight + bleed), 'stroke-linecap': 'round' },
	sun: { fill: '#fff' },
};

/** The mask region, in view box units, which must contain every reveal mask including its caps. */
export const chatWorkingLogoDrawMaskBounds = { x: '0', y: '0', width: '1024', height: '1024' } as const;

export const chatWorkingLogoDrawDuration = 2667;

export interface IChatWorkingLogoDrawFrame {
	readonly paths: Readonly<Record<ChatWorkingLogoDrawBand, string>>;
	readonly tail: number;
	readonly head: number;
	readonly assembled: boolean;
}

const clamp = (value: number): number => value < 0 ? 0 : value > 1 ? 1 : value;

const tieDuration = 0.4;
const holdEnd = 0.55;
const untieEnd = 0.95;

function easeOutCubic(value: number): number {
	const remaining = 1 - clamp(value);
	return 1 - remaining * remaining * remaining;
}

function easeInCubic(value: number): number {
	const amount = clamp(value);
	return amount * amount * amount;
}

function format(value: number): string {
	const rounded = Math.round(value * 1000) / 1000;
	return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** One piece of the arch's centerline: a straight leg or a quarter of the vault. */
interface IArchPiece {
	readonly length: number;
	pointAt(distance: number): Point;
	/** Path command that continues from the piece's point at some earlier distance to the point at `distance`. */
	commandTo(distance: number): string;
}

const legLength = archFoot - archSpring;
const quarterLength = Math.PI * archRadius / 2;

function line(from: Point, to: Point): IArchPiece {
	const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
	const pointAt = (distance: number): Point => {
		const amount = length === 0 ? 0 : distance / length;
		return [from[0] + (to[0] - from[0]) * amount, from[1] + (to[1] - from[1]) * amount];
	};
	return {
		length,
		pointAt,
		commandTo: distance => {
			const [x, y] = pointAt(distance);
			return `L${format(x)} ${format(y)}`;
		},
	};
}

/** A clockwise (on screen) quarter of the vault, starting at the given angle measured from the positive x axis with y up. */
function quarter(startAngle: number): IArchPiece {
	const pointAt = (distance: number): Point => {
		const angle = startAngle - distance / archRadius;
		return [archCenterX + archRadius * Math.cos(angle), archSpring - archRadius * Math.sin(angle)];
	};
	return {
		length: quarterLength,
		pointAt,
		commandTo: distance => {
			const [x, y] = pointAt(distance);
			return `A${archRadius} ${archRadius} 0 0 1 ${format(x)} ${format(y)}`;
		},
	};
}

/** The arch is drawn as one pen stroke from the left foot, over the vault, down to the right foot. */
const archPieces: readonly IArchPiece[] = [
	line([archLeft, archFoot], [archLeft, archSpring]),
	quarter(Math.PI),
	quarter(Math.PI / 2),
	line([archRight, archSpring], [archRight, archFoot]),
];
const archLength = legLength * 2 + quarterLength * 2;
const barLength = archRight - archLeft;
/** Budget of the timeline spent opening the skylight, in the same units as the strokes. */
const sunLength = 220;

const archEnd = archLength;
const barEnd = archEnd + barLength;
const totalLength = barEnd + sunLength;

function archPath(start: number, end: number): string {
	if (end - start <= 1e-6) {
		return '';
	}
	let path = '';
	let pieceStart = 0;
	for (const piece of archPieces) {
		const pieceEnd = pieceStart + piece.length;
		const low = Math.max(start, pieceStart);
		const high = Math.min(end, pieceEnd);
		if (high > low) {
			if (!path) {
				const [x, y] = piece.pointAt(low - pieceStart);
				path = `M${format(x)} ${format(y)}`;
			}
			path += piece.commandTo(high - pieceStart);
		}
		pieceStart = pieceEnd;
	}
	return path;
}

function barPath(start: number, end: number): string {
	return end - start <= 1e-6 ? '' : `M${format(archLeft + start)} ${barY}H${format(archLeft + end)}`;
}

function sunPath(start: number, end: number): string {
	// The disc grows while the head passes through the skylight's budget and shrinks while the tail does.
	const radius = (sunRadius + bleed / 2) * (clamp(end / sunLength) - clamp(start / sunLength));
	return radius <= 1e-3 ? '' : circlePath(sunX, sunY, radius);
}

function bands(start: number, end: number): Readonly<Record<ChatWorkingLogoDrawBand, string>> {
	return {
		arch: archPath(Math.min(start, archEnd), Math.min(end, archEnd)),
		bar: barPath(Math.min(Math.max(start - archEnd, 0), barLength), Math.min(Math.max(end - archEnd, 0), barLength)),
		sun: sunPath(Math.max(start - barEnd, 0), Math.max(end - barEnd, 0)),
	};
}

const emptyPaths = bands(0, 0);
const tiedPaths = bands(0, totalLength);

/**
 * Returns the reveal masks for a point in the loop: the mark is drawn, held, erased from where it started,
 * and rests empty before the next loop.
 */
export function getChatWorkingLogoDrawFrame(progress: number): IChatWorkingLogoDrawFrame {
	const wrapped = progress >= 0 && progress < 1 ? progress : ((progress % 1) + 1) % 1;
	if (wrapped < tieDuration) {
		const head = totalLength * easeOutCubic(wrapped / tieDuration);
		return { paths: head > 0 ? bands(0, head) : emptyPaths, tail: 0, head, assembled: false };
	}
	if (wrapped < holdEnd) {
		return { paths: tiedPaths, tail: 0, head: totalLength, assembled: true };
	}
	if (wrapped < untieEnd) {
		const tail = totalLength * easeInCubic((wrapped - holdEnd) / (untieEnd - holdEnd));
		return { paths: bands(tail, totalLength), tail, head: totalLength, assembled: false };
	}
	return { paths: emptyPaths, tail: totalLength, head: totalLength, assembled: false };
}
