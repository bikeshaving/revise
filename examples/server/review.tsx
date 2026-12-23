/**
 * The history of a document, to look through and take changes back from: two
 * handles on a timeline pick the versions to compare.
 */
import {createElement} from "@b9g/crank/crank.js";
import type {Context, Element as CrankElement} from "@b9g/crank/crank.js";
import {EditableState} from "@b9g/revise/state.js";
import type {EditId, Review, StateMessage} from "@b9g/revise/state.js";

import {groupSpans, keyOf, versionAt} from "./changes.ts";
import type {Change, Run} from "./changes.ts";

/** How many bars the timeline has at most. */
const BARS = 120;

/** How long to wait for more edits before replaying the history again. */
const SETTLE = 300;

/** A color for a copy, the same wherever it is shown. */
export function colorOf(id: string, alpha = 1): string {
	let hash = 0;
	for (const char of id) {
		hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
	}

	return `hsl(${hash % 360} 70% 38% / ${alpha})`;
}

function formatTime(time: number | undefined): string {
	if (time === undefined) {
		return "";
	}

	const date = new Date(time);
	const isToday = date.toDateString() === new Date().toDateString();
	return date.toLocaleString(undefined, {
		...(isToday ? {} : {month: "short", day: "numeric"}),
		hour: "numeric",
		minute: "2-digit",
	});
}

function excerpt(text: string): string {
	const line = text.replace(/\s+/g, " ").trim();
	return line
		? `“${line.length > 48 ? line.slice(0, 47) + "…" : line}”`
		: text.includes("\n")
			? text.length > 1 ? "line breaks" : "a line break"
			: "a space";
}

function describe({inserted, deleted, source}: Change): string {
	const verb = source === "paste" ? "Pasted" : "Added";
	return inserted && deleted
		? `Replaced ${excerpt(deleted)} with ${excerpt(inserted)}`
		: inserted ? `${verb} ${excerpt(inserted)}` : `Deleted ${excerpt(deleted)}`;
}

/** Who made most of the edits in each stretch of the history. */
function barsOf(
	messages: StateMessage[],
): Array<{author: string; size: number}> {
	const count = Math.min(BARS, messages.length);
	return Array.from({length: count}, (_, i) => {
		const start = Math.floor(i * messages.length / count);
		const end = Math.floor((i + 1) * messages.length / count);
		const sizes = new Map<string, number>();
		for (const {id: [, site]} of messages.slice(start, end)) {
			sizes.set(site, (sizes.get(site) ?? 0) + 1);
		}

		const [author] = [...sizes].sort((a, b) => b[1] - a[1])[0];
		return {author, size: end - start};
	});
}

export interface ReviewPaneProps {
	/** Every edit of the document so far, with when each was made. */
	messages: Map<string, StateMessage>;

	/** Takes back edits. Returns what to tell the user. */
	onreject: (ids: EditId[]) => string;
	onundo: (() => void) | undefined;
}

export function *ReviewPane(this: Context<ReviewPaneProps>, {
	messages,
	onreject,
	onundo,
}: ReviewPaneProps): Generator<CrankElement> {
	let review: Review;
	let replayed = -1;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let from: number | undefined;

	/** Undefined for the latest, however many more come. */
	let to: number | undefined;
	let view: "changes" | "authors" = "changes";
	let active: string | undefined;
	let notice = "";
	let bars: Array<{author: string; size: number}> = [];
	let shown: {key: string; runs: Run[]; changes: Change[]} | undefined;
	this.cleanup(() => clearTimeout(timer));

	const replay = (): void => {
		clearTimeout(timer);
		timer = undefined;
		replayed = messages.size;
		// The document began empty: the first edit wrote what it started with.
		review = new EditableState({
			id: "review",
			snapshot: {
				base: "",
				trimmed: {},
				heads: [],
				messages: [...messages.values()],
			},
		}).review();
		bars = barsOf(review.messages);
		shown = undefined;
	};

	const nameOf = (change: Change): string => keyOf(change.ids[0]);

	const show = (key: string, where: "text" | "list"): void => {
		this.refresh(() => {
			active = active === key ? undefined : key;
			this.after((el: HTMLElement) => {
				el
					.querySelector(
						`${where === "text" ? ".reviewed" : ".changes"} [data-change="${key}"]`,
					)
					?.scrollIntoView({block: "nearest"});
			});
		});
	};

	const reject = (ids: EditId[]): void => {
		const result = onreject(ids);
		this.refresh(() => {
			notice = result;
			active = undefined;
		});
	};

	for ({messages, onreject, onundo} of this) {
		if (replayed < 0) {
			replay();
		} else if (messages.size !== replayed && timer === undefined) {
			timer = setTimeout(() => this.refresh(replay), SETTLE);
		}

		const all = review!.messages;
		const count = all.length;
		// Not what the server began the document with.
		from ??= Math.max(0, all.findIndex(({id}) => id[1] !== "server"));
		const first = Math.min(from, count);
		const last = Math.min(to ?? count, count);
		const isLatest = last === count;
		const timeAt = (index: number): string =>
			index === 0
				? "the start"
				: formatTime(messages.get(keyOf(all[index - 1].id))?.time) ||
					`edit ${index}`;

		const key = `${first} ${last}`;
		if (shown?.key !== key) {
			const spans = review!.compare(
				versionAt(all, first),
				versionAt(all, last),
				{gone: true},
			);
			shown = {key, ...groupSpans(spans, messages)};
		}

		const {runs, changes} = shown;
		const authors = [
			...new Set(
				runs
					.filter(({kind}) => kind !== "delete")
					.map(({author}) => author ?? ""),
			),
		].filter(Boolean);
		const move = (which: "from" | "to") => (ev: Event) => {
			const input = ev.target as HTMLInputElement;
			this.refresh(() => {
				const index = Number(input.value);
				if (which === "from") {
					from = Math.min(index, last);
				} else {
					const next = Math.max(index, first);
					to = next === count ? undefined : next;
				}

				active = undefined;
				notice = "";
			});
			// A handle stops at the other one.
			input.value = String(which === "from" ? from : to ?? count);
		};

		yield (
			<section class="review" aria-label="History">
				<div class="timeline">
					<div class="bars" aria-hidden="true">
						{bars.map(({author}, i) => {
							const middle = (i + 0.5) * count / bars.length;
							return (
								<i
									class={middle > first && middle < last ? "in" : ""}
									style={{background: colorOf(author)}}
								/>
							);
						})}
					</div>
					<input
						type="range"
						min="0"
						max={count}
						value={first}
						aria-label="Compare from"
						aria-valuetext={timeAt(first)}
						oninput={move("from")}
					/>
					<input
						type="range"
						min="0"
						max={count}
						value={last}
						aria-label="Compare to"
						aria-valuetext={isLatest ? "now" : timeAt(last)}
						oninput={move("to")}
					/>
				</div>
				<div class="bounds">
					<span>
						From <b>{timeAt(first)}</b> to{" "}
						<b>{isLatest ? "now" : timeAt(last)}</b>
						{" · "}{last - first} {last - first === 1 ? "edit" : "edits"}
					</span>
					<div class="views" role="group" aria-label="Show">
						{(["changes", "authors"] as const).map((name) => (
							<button
								aria-pressed={String(view === name)}
								onclick={() => this.refresh(() => {
									view = name;
								})}
							>
								{name === "changes" ? "Changes" : "Who wrote what"}
							</button>
						))}
					</div>
				</div>
				<div class="columns">
					<div class="reviewed" data-view={view}>
						{view === "changes"
							? runs.map(({text, kind, change}) => {
								if (!kind || !change) {
									return text;
								}

								const Tag = kind === "insert" ? "ins" : "del";
								const name = nameOf(change);
								return (
									<Tag
										data-change={name}
										class={active === name ? "active" : ""}
										style={{
											"text-decoration-color": colorOf(change.authors[0]),
											background: colorOf(
												change.authors[0],
												active === name ? 0.35 : 0.14,
											),
										}}
										onclick={() => show(name, "list")}
									>
										{text.replace(/\n/g, "↵\n")}
									</Tag>
								);
							})
							: runs
								.filter(({kind}) => kind !== "delete")
								.map(({text, author}) =>
									author
										? (
											<span
												data-author={author}
												title={author}
												style={{
													background: colorOf(author, 0.16),
													"box-shadow": `inset 0 -2px ${colorOf(author)}`,
												}}
											>
												{text}
											</span>
										)
										: text)}
					</div>
					{view === "changes"
						? (
							<div class="side">
								<p class="notice" role="status">
									{notice}
									{notice && onundo && (
										<button
											onclick={() => {
												onundo!();
												this.refresh(() => {
													notice = "";
												});
											}}
										>
											Undo
										</button>
									)}
								</p>
								{!isLatest && !!changes.length && (
									<p class="hint">
										Move the right handle to the end to reject changes.
									</p>
								)}
								{changes.length
									? (
										<ol class="changes">
											{changes.map((change) => {
												const name = nameOf(change);
												return (
													<li
														key={name}
														data-change={name}
														class={active === name ? "active" : ""}
														style={{"border-color": colorOf(change.authors[0])}}
													>
														<button
															class="what"
															aria-pressed={String(active === name)}
															onclick={() => show(name, "text")}
														>
															<small>
																{change.authors.join(" and ")}
																{change.end !== undefined &&
																	` · ${formatTime(change.end)}`}
															</small>
															{describe(change)}
														</button>
														{isLatest && (
															<button
																class="reject"
																aria-label={`Reject: ${describe(change)}`}
																onclick={() => reject(change.ids)}
															>
																Reject
															</button>
														)}
													</li>
												);
											})}
										</ol>
									)
									: <p class="hint">Nothing changed between these.</p>}
							</div>
						)
						: (
							<ul class="side authors">
								{authors.map((author) => (
									<li>
										<i style={{background: colorOf(author)}} />
										{author === "server" ? "The starting text" : author}
									</li>
								))}
							</ul>
						)}
				</div>
			</section>
		);
	}
}
