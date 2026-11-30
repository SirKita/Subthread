import { render } from 'preact';
import { BRAND } from '../../lib/brand';
import { t, uiLanguage } from '../../lib/i18n';
import { resolveTheme } from '../../lib/reader/theme';
import { App } from './App';
import { applyTheme, systemDarkQuery, themeHint } from './theme-dom';
// pdf.js's stylesheet for pages, text layer and annotation layer; ours comes after it.
import 'pdfjs-dist/web/pdf_viewer.css';
import './style.css';

const theme = themeHint();
applyTheme(theme, resolveTheme(theme, systemDarkQuery().matches));
document.documentElement.lang = uiLanguage();
document.title = t('readerTitle', BRAND.name);
render(<App initialTheme={theme} />, document.getElementById('root')!);
