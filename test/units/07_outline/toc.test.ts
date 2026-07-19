import * as path from 'path'
import { type TeXElement, TeXElementType } from '../../../src/types'
import { toc } from '../../../src/outline/structure/toc'
import { assert } from '../utils'

describe(path.basename(__filename).split('.')[0] + ':', () => {
	function section(name: string, label: string, children: TeXElement[] = []): TeXElement {
		return {
			type: TeXElementType.Section,
			name, label, children,
			lineFr: 0, lineTo: 0, filePath: 'main.tex'
		}
	}

	describe('parseContentsLines', () => {
		it('should parse entries written with hyperref anchors', () => {
			const entries = toc.parseContentsLines([
				'\\contentsline {section}{\\numberline {1}Introduction}{3}{section.1}%',
				'\\contentsline {subsection}{\\numberline {1.1}Background}{4}{subsection.1.1}%'
			].join('\n'))

			assert.deepStrictEqual(entries, [
				{ level: 'section', title: 'introduction', page: '3' },
				{ level: 'subsection', title: 'background', page: '4' }
			])
		})

		it('should parse entries written without hyperref anchors', () => {
			const entries = toc.parseContentsLines('\\contentsline {chapter}{\\numberline {1}Start}{7}')

			assert.deepStrictEqual(entries, [{ level: 'chapter', title: 'start', page: '7' }])
		})

		it('should handle nested groups in the title', () => {
			const entries = toc.parseContentsLines(
				'\\contentsline {section}{\\numberline {2}A \\textbf {bold} {title}}{11}{section.2}%')

			assert.deepStrictEqual(entries, [{ level: 'section', title: 'a bold title', page: '11' }])
		})

		it('should handle escaped braces in the title', () => {
			const entries = toc.parseContentsLines(
				'\\contentsline {section}{\\numberline {3}Braces \\{ and \\}}{12}{section.3}%')

			assert.strictEqual(entries.length, 1)
			assert.strictEqual(entries[0].page, '12')
		})

		it('should keep roman page numbers of the front matter', () => {
			const entries = toc.parseContentsLines('\\contentsline {chapter}{Preface}{iv}{chapter*.1}%')

			assert.deepStrictEqual(entries, [{ level: 'chapter', title: 'preface', page: 'iv' }])
		})

		it('should strip formatting macros around the page number', () => {
			const entries = toc.parseContentsLines('\\contentsline {section}{\\numberline {1}Intro}{\\textbf {9}}{section.1}%')

			assert.deepStrictEqual(entries, [{ level: 'section', title: 'intro', page: '9' }])
		})

		it('should ignore entries without a page number', () => {
			const entries = toc.parseContentsLines('\\contentsline {section}{\\numberline {1}Intro}{}{section.1}%')

			assert.deepStrictEqual(entries, [])
		})

		it('should ignore malformed entries', () => {
			const entries = toc.parseContentsLines('\\contentsline {section}{\\numberline {1}Intro')

			assert.deepStrictEqual(entries, [])
		})

		it('should return nothing on an empty file', () => {
			assert.deepStrictEqual(toc.parseContentsLines(''), [])
		})

		it('should drop the number and spacing that part entries carry instead of numberline', () => {
			const entries = toc.parseContentsLines(
				'\\contentsline {part}{I\\hspace {1em}Main Theories}{15}{part.1}%')

			assert.deepStrictEqual(entries, [{ level: 'part', title: 'main theories', page: '15' }])
		})

		it('should not leave spacing macro arguments in the title', () => {
			const entries = toc.parseContentsLines(
				'\\contentsline {section}{\\numberline {1}Intro\\hspace {2em}End}{4}{section.1}%')

			assert.strictEqual(entries[0].title, 'intro end')
		})

		it('should parse entries with non-latin titles', () => {
			const entries = toc.parseContentsLines(
				'\\contentsline {subsection}{\\numberline {1.1}Теории поля}{14}{subsection.1.1}%')

			assert.deepStrictEqual(entries, [{ level: 'subsection', title: 'теории поля', page: '14' }])
		})

		it('should parse an entry whose numberline is empty', () => {
			const entries = toc.parseContentsLines(
				'\\contentsline {section}{\\numberline {}Preface }{13}{section*.1}%')

			assert.deepStrictEqual(entries, [{ level: 'section', title: 'preface', page: '13' }])
		})
	})

	describe('assignPages', () => {
		it('should assign pages to a nested structure in document order', () => {
			const struct = [
				section('section', 'Introduction', [section('subsection', 'Background')]),
				section('section', 'Method')
			]

			toc.assignPages(struct, [
				{ level: 'section', title: 'introduction', page: '3' },
				{ level: 'subsection', title: 'background', page: '4' },
				{ level: 'section', title: 'method', page: '6' }
			], { index: 0 })

			assert.strictEqual(struct[0].page, '3')
			assert.strictEqual(struct[0].children[0].page, '4')
			assert.strictEqual(struct[1].page, '6')
		})

		it('should assign a page to a starred section listed via addcontentsline', () => {
			const struct = [
				{ ...section('chapter', 'Preface'), type: TeXElementType.SectionAst },
				section('chapter', 'Introduction')
			]

			toc.assignPages(struct, [
				{ level: 'chapter', title: 'preface', page: 'iv' },
				{ level: 'chapter', title: 'introduction', page: '1' }
			], { index: 0 })

			assert.strictEqual(struct[0].page, 'iv')
			assert.strictEqual(struct[1].page, '1')
		})

		it('should not let an unlisted starred section consume the next entry', () => {
			const struct = [
				{ ...section('section', 'Abstract'), type: TeXElementType.SectionAst },
				section('section', 'Introduction')
			]

			toc.assignPages(struct, [{ level: 'section', title: 'introduction', page: '3' }], { index: 0 })

			assert.strictEqual(struct[0].page, undefined)
			assert.strictEqual(struct[1].page, '3')
		})

		it('should match a numbered section on level when the title does not survive flattening', () => {
			const struct = [section('section', 'Einstein said $E = mc^2$')]

			toc.assignPages(struct, [{ level: 'section', title: 'einstein said e = mc2', page: '8' }], { index: 0 })

			assert.strictEqual(struct[0].page, '8')
		})

		it('should skip over entries of another level', () => {
			const struct = [section('section', 'Introduction')]

			toc.assignPages(struct, [
				{ level: 'chapter', title: 'front', page: '1' },
				{ level: 'section', title: 'introduction', page: '3' }
			], { index: 0 })

			assert.strictEqual(struct[0].page, '3')
		})

		it('should leave a page undefined rather than match beyond the lookahead', () => {
			const struct = [section('section', 'Introduction')]
			const entries = Array.from({ length: 6 }, () => ({ level: 'chapter', title: 'other', page: '1' }))
			entries.push({ level: 'section', title: 'introduction', page: '9' })

			toc.assignPages(struct, entries, { index: 0 })

			assert.strictEqual(struct[0].page, undefined)
		})

		it('should not consume an entry for an unmatched element', () => {
			const struct = [section('part', 'Part One'), section('section', 'Introduction')]

			toc.assignPages(struct, [{ level: 'section', title: 'introduction', page: '3' }], { index: 0 })

			assert.strictEqual(struct[0].page, undefined)
			assert.strictEqual(struct[1].page, '3')
		})
	})
})
