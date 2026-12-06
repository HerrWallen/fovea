import { StateEffect } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { getActiveLanguage, type Language } from '../i18n/translations';

export const setEditorLanguage = StateEffect.define<Language>();

export abstract class LocalizedWidget extends WidgetType {
  protected readonly language = getActiveLanguage();
}
