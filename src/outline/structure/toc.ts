import * as path from 'path'
import { lw } from '../../lw'
import { type TeXElement, TeXElementType } from '../../types'

const logger = lw.log('Structure', 'ToC')

type TocEntry = {
    // The sectioning level, e.g., `section`, as written by \contentsline.
    level: string,
    // The normalized title, used to tell entries apart when the levels alone
    // are ambiguous.
    title: string,
    // The printed page number, e.g., `3` or `iv`.
    page: string
}

/**
 * How far ahead to look for a matching .toc entry before giving up on an
 * element. Entries added by \addcontentsline, or sections whose macro name
 * differs from the level name written to the .toc, would otherwise desync the
 * two sequences permanently.
 */
const LOOKAHEAD = 5

/**
 * Annotate sections with the page they start on in the compiled PDF.
 *
 * Page numbers do not exist in the source, only in build artifacts. The .toc
 * file is used here as it is a single read, is already in document order, and
 * carries the *printed* page number, including roman-numbered front matter.
 *
 * The .toc is written by the previous compilation, so the numbers lag one run
 * behind, as they do in the typeset document itself.
 *
 * @param struct The structure tree, already nested and numbered.
 * @param rootFile The root TeX file, used to locate the .toc.
 * @param levels The sectioning macros tracked by the outline, from
 * view.outline.sections. Entries of any other level, e.g., `paragraph`, are
 * dropped so that the two sequences stay aligned.
 */
export async function addPageNumber(struct: TeXElement[], rootFile: string, levels: string[]): Promise<TeXElement[]> {
    if (!rootFile) {
        logger.log('No root file, skipping page numbers.')
        return struct
    }
    try {
        const entries = await parseToc(rootFile, levels)
        if (entries.length === 0) {
            return struct
        }
        const sections = countSections(struct)
        const assigned = assignPages(struct, entries, { index: 0 })
        logger.log(`Assigned ${assigned} of ${sections} sections a page number from ${entries.length} .toc entries.`)
        if (assigned === 0 && sections > 0) {
            logger.log('No section matched a .toc entry. The .toc is likely stale; rebuild the document.')
        } else if (assigned < sections) {
            logger.log(`${sections - assigned} sections went unmatched, e.g., starred sections absent from the .toc.`)
        }
    } catch (err) {
        // Page numbers are cosmetic, so never fail the whole outline over them.
        logger.logError('Failed to add page numbers from .toc .', err)
    }
    return struct
}

/**
 * Count the sections of a structure tree, i.e., the elements that can carry a
 * page number.
 */
function countSections(struct: TeXElement[]): number {
    return struct.reduce((count, element) =>
        count
        + (element.type === TeXElementType.Section || element.type === TeXElementType.SectionAst ? 1 : 0)
        + countSections(element.children), 0)
}

/**
 * Read and parse the .toc file belonging to the given root file.
 *
 * @param rootFile The root TeX file.
 * @param levels The sectioning macros tracked by the outline.
 * @returns The \contentsline entries in document order, empty if the .toc is
 * absent, e.g., when the document has no \tableofcontents.
 */
async function parseToc(rootFile: string, levels: string[]): Promise<TocEntry[]> {
    const rootDir = path.dirname(rootFile)
    const fileName = path.parse(lw.file.getJobname(rootFile)).name + '.toc'
    const tried: string[] = []
    // The .toc is written to the aux directory, which falls back to the output
    // directory under some recipes.
    for (const dir of [lw.file.getAuxDir(rootFile), lw.file.getOutDir(rootFile)]) {
        const tocPath = path.resolve(rootDir, path.join(dir, fileName))
        if (tried.includes(tocPath)) {
            continue
        }
        tried.push(tocPath)
        if (!await lw.file.exists(tocPath)) {
            logger.log(`No .toc at ${tocPath} .`)
            continue
        }
        const content = await lw.file.read(tocPath)
        if (content === undefined) {
            logger.log(`Cannot read .toc ${tocPath} , though it exists.`)
            continue
        }
        const all = parseContentsLines(content)
        // The .toc lists everything down to \subparagraph, while the outline
        // only tracks view.outline.sections. Dropping the rest keeps the two
        // sequences aligned; documents heavy in \paragraph would otherwise push
        // real sections out of the lookahead window entirely.
        const entries = all.filter(entry => levels.includes(entry.level))
        logger.log(`Found ${all.length} entries in .toc ${tocPath} , ${entries.length} at outline levels ${levels.join('/')} .`)
        if (all.length === 0 && content.includes('\\contentsline')) {
            logger.log('The .toc has \\contentsline entries that could not be parsed.')
        }
        return entries
    }
    logger.log(`No .toc found for ${rootFile} in ${tried.join(' , ')} , skipping page numbers. Does the document have \\tableofcontents, and has it been built?`)
    return []
}

/**
 * Extract the entries of a .toc file.
 *
 * Each entry is written as `\contentsline {level}{title}{page}{anchor}`, where
 * the anchor is only present with hyperref. The title may contain arbitrary
 * nested groups, so the arguments are scanned for balanced braces instead of
 * matched with a regular expression.
 *
 * @param content The content of a .toc file.
 * @returns The parsed entries in document order.
 */
function parseContentsLines(content: string): TocEntry[] {
    const entries: TocEntry[] = []
    const macro = '\\contentsline'
    let index = content.indexOf(macro)
    while (index >= 0) {
        const args = readGroups(content, index + macro.length, 3)
        if (args.length === 3) {
            const page = stripMacros(args[2])
            if (page !== '') {
                entries.push({
                    level: stripMacros(args[0]),
                    // \numberline holds the section number, not the title.
                    // \part writes no \numberline, emitting the number followed
                    // by \hspace {1em} instead, so drop that prefix as well.
                    title: normalize(args[1]
                        .replace(/\\numberline\s*\{[^}]*\}/, '')
                        .replace(/^[\dIVXLCDMivxlcdm]*\s*\\hspace\*?\s*\{[^{}]*\}/, '')),
                    page
                })
            }
        }
        index = content.indexOf(macro, index + macro.length)
    }
    return entries
}

/**
 * Read a number of consecutive brace-delimited groups.
 *
 * @param content The string to read from.
 * @param start The position just after the macro name.
 * @param count The number of groups to read.
 * @returns The contents of the groups, fewer than `count` if the groups are
 * malformed or run out.
 */
function readGroups(content: string, start: number, count: number): string[] {
    const groups: string[] = []
    let pos = start
    while (groups.length < count) {
        while (pos < content.length && /\s/.test(content[pos])) {
            pos++
        }
        if (content[pos] !== '{') {
            return groups
        }
        const from = pos + 1
        let depth = 0
        while (pos < content.length) {
            const char = content[pos]
            if (char === '\\') {
                // Skip escaped braces, e.g., \{ in a section title.
                pos += 2
                continue
            }
            if (char === '{') {
                depth++
            } else if (char === '}') {
                depth--
                if (depth === 0) {
                    break
                }
            }
            pos++
        }
        if (depth !== 0) {
            return groups
        }
        groups.push(content.slice(from, pos))
        pos++
    }
    return groups
}

/**
 * Reduce a .toc argument to its plain text, dropping formatting macros and
 * grouping braces, e.g., `\textbf {iv}` to `iv`.
 */
function stripMacros(arg: string): string {
    return arg.replace(/\\[a-zA-Z]+\s*/g, '').replace(/[{}]/g, '').trim()
}

/**
 * Reduce a title to a form comparable between the .toc and the structure,
 * where spacing and formatting macros need not agree.
 */
function normalize(title: string): string {
    // Spacing macros must lose their argument too, or \hspace {1em} leaves a
    // stray `1em` in the middle of the title.
    const spaced = title.replace(/\\(?:h|v)space\*?\s*\{[^{}]*\}/g, ' ')
        .replace(/\\(?:hskip|vskip|kern)\s*[^\s{}]*/g, ' ')
    return stripMacros(spaced).replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Walk the structure in document order, consuming .toc entries as sections are
 * met.
 *
 * Both sequences follow the source, so a cursor over the entries is enough.
 * Whether a starred section writes a \contentsline cannot be told from the
 * source, as `\section*{}` alone writes none while the common
 * `\chapter*{Preface}\addcontentsline{toc}{chapter}{Preface}` idiom does. Titles
 * therefore decide: a starred section only takes an entry whose title matches,
 * so an unlisted one cannot consume the entry of the section following it.
 *
 * Numbered sections fall back to matching on level alone, as a title may
 * contain markup that does not survive either side's flattening. Anything
 * unmatched within `LOOKAHEAD` entries is left without a page, keeping one bad
 * match from shifting the rest of the document.
 *
 * @param struct The structure tree.
 * @param entries The .toc entries.
 * @param cursor The position in `entries`, shared across the recursion.
 */
function assignPages(struct: TeXElement[], entries: TocEntry[], cursor: { index: number }): number {
    let assigned = 0
    for (const element of struct) {
        if (element.type === TeXElementType.Section || element.type === TeXElementType.SectionAst) {
            const limit = Math.min(entries.length, cursor.index + LOOKAHEAD)
            const title = normalize(element.label)
            let fallback = -1
            for (let i = cursor.index; i < limit; i++) {
                if (entries[i].level !== element.name) {
                    continue
                }
                if (entries[i].title === title) {
                    fallback = i
                    break
                }
                if (fallback === -1 && element.type === TeXElementType.Section) {
                    fallback = i
                }
            }
            if (fallback >= 0) {
                element.page = entries[fallback].page
                cursor.index = fallback + 1
                assigned++
            }
        }
        if (element.children.length > 0) {
            assigned += assignPages(element.children, entries, cursor)
        }
    }
    return assigned
}

export const toc = {
    parseContentsLines,
    assignPages
}
