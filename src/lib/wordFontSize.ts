import { Extension } from '@tiptap/core';
import '@tiptap/extension-text-style';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    fontSize: {
      /** Sets exact font size (e.g. '16pt') on the current selection or stored marks. */
      setFontSize: (fontSize: string) => ReturnType;
      /** Removes explicit font size override on the current selection or stored marks. */
      unsetFontSize: () => ReturnType;
    };
  }
}

/**
 * TipTap FontSize extension backed by TextStyle mark so font size applies
 * strictly to selected characters (or newly typed text when nothing is selected)
 * and persists cleanly through HTML save/reload and DOCX export.
 */
export const FontSize = Extension.create({
  name: 'fontSize',

  addOptions() {
    return {
      types: ['textStyle'],
    };
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) => {
              const raw = element.style.fontSize;
              return raw ? raw.replace(/['"]+/g, '').trim() : null;
            },
            renderHTML: (attributes) => {
              if (!attributes.fontSize) return {};
              return { style: `font-size: ${attributes.fontSize}` };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontSize:
        (fontSize: string) =>
        ({ chain }) =>
          chain().setMark('textStyle', { fontSize }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run(),
    };
  },
});
