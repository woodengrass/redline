import { mount } from './mount.ts';

if (window.top === window && !document.querySelector('redline-root')) void mount();
