import { render } from 'preact';
import { BRAND } from '../../lib/brand';
import { t, uiLanguage } from '../../lib/i18n';
import { App } from './App';
// pdf.js's stylesheet for pages, text layer and annotation layer; ours comes after it.
import 'pdfjs-dist/web/pdf_viewer.css';
import './style.css';

document.documentElement.lang = uiLanguage();
document.title = t('readerTitle', BRAND.name);
render(<App />, document.getElementById('root')!);
