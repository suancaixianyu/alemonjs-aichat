import React, { createContext, useContext } from "react";

// src/panel/urls.tsx
const PanelBasePath = createContext("");
const panelUrl = (basePath, url) => url.startsWith("/") && !url.startsWith("//") ? `${basePath}${url}` : url;
const PanelLink = ({ href, ...props }) => {
	const basePath = useContext(PanelBasePath);
	return /* @__PURE__ */ React.createElement("a", {
		...props,
		href: href ? panelUrl(basePath, href) : href
	});
};
const PanelForm = ({ action, ...props }) => {
	const basePath = useContext(PanelBasePath);
	return /* @__PURE__ */ React.createElement("form", {
		...props,
		action: typeof action === "string" ? panelUrl(basePath, action) : action
	});
};
const PanelImage = ({ src, ...props }) => {
	const basePath = useContext(PanelBasePath);
	return /* @__PURE__ */ React.createElement("img", {
		...props,
		src: typeof src === "string" ? panelUrl(basePath, src) : src
	});
};

export { PanelBasePath, PanelForm, PanelImage, PanelLink, panelUrl };