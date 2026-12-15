const heading = /^(#{1,6})[ \t]+\S/;
/** Only scrub appended text, never the base system prompt (including AGENTS.md). */
export function stripAppendedSections(base, final, rules) {
    if (!final.startsWith(base) || final === base || rules.length === 0)
        return final;
    const suffix = final.slice(base.length);
    const lines = suffix.split('\n');
    const kept = [];
    let removed = false;
    for (let i = 0; i < lines.length;) {
        const line = lines[i].trimEnd();
        const level = heading.exec(line)?.[1].length;
        if ((i > 0 || base.endsWith('\n') || base === '') && rules.some(rule => level ? line === rule : line.startsWith(rule))) {
            removed = true;
            i++;
            while (i < lines.length) {
                const next = heading.exec(lines[i])?.[1].length;
                if (level ? next !== undefined && next <= level : next !== undefined || !lines[i].trim())
                    break;
                i++;
            }
        }
        else {
            kept.push(lines[i++]);
        }
    }
    if (!removed)
        return final;
    return base + kept.join('\n').trimEnd();
}
