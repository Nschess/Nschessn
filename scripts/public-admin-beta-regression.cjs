"use strict";

const fs = require("node:fs");

const html = fs.readFileSync("index.html", "utf8");
const app = fs.readFileSync("assets/app.js", "utf8");
const adminStart = html.indexOf('<section id="admin"');
const adminEnd = adminStart >= 0 ? html.indexOf("\n    </section>", adminStart) : -1;
const adminMarkup = adminStart >= 0 && adminEnd > adminStart ? html.slice(adminStart, adminEnd) : "";
const routeStart = app.indexOf("function getConfigFromHash(hashValue)");
const routeEnd = routeStart >= 0 ? app.indexOf("\n      function clearActiveTabs", routeStart) : -1;
const routeParser = routeStart >= 0 && routeEnd > routeStart ? app.slice(routeStart, routeEnd) : "";
const featureMapStart = app.indexOf("const deferredFeatureInitializers =");
const featureMapBrace = featureMapStart >= 0 ? app.indexOf("{", featureMapStart) : -1;
const featureMapEndObject = featureMapBrace >= 0 ? app.indexOf("\n    };", featureMapBrace) : -1;
const featureMapEndFrozen = featureMapBrace >= 0 ? app.indexOf("\n    });", featureMapBrace) : -1;
const featureMapEnd = featureMapEndObject >= 0 ? featureMapEndObject : featureMapEndFrozen;
const featureMap = featureMapStart >= 0 && featureMapEnd > featureMapStart ? app.slice(featureMapStart, featureMapEnd) : "";
const routeMapStart = app.indexOf("const routeModuleNames = Object.freeze({");
const routeMapEnd = routeMapStart >= 0 ? app.indexOf("\n    });", routeMapStart) : -1;
const routeMap = routeMapStart >= 0 && routeMapEnd > routeMapStart ? app.slice(routeMapStart, routeMapEnd) : "";

function requireContract(condition, message) {
  if (!condition) throw new Error(message);
}

requireContract(adminMarkup, "Public-beta Admin placeholder section is missing.");
requireContract(featureMapStart >= 0 && featureMapBrace > featureMapStart && featureMapEnd > featureMapBrace,
  "Could not locate the production deferred initializer map; Admin exclusion must not pass vacuously.");
requireContract(routeMapStart >= 0 && routeMapEnd > routeMapStart,
  "Could not locate the production route-module map; Admin exclusion must not pass vacuously.");
requireContract(/data-admin-panel\s+hidden/.test(adminMarkup), "Admin section must be hidden in static markup before JavaScript starts.");
requireContract(/Admin tools unavailable/.test(adminMarkup) && /disabled for the public beta/.test(adminMarkup), "Admin placeholder must truthfully state that the workflow is unavailable.");
requireContract(/if \(cleanHash === "admin"\) return null;/.test(routeParser), "Direct #admin navigation must resolve to Home rather than activate the incomplete panel.");
requireContract(!/admin\s*:\s*setupAdminPanel/.test(featureMap), "Admin event handlers must not be initialized in the public beta.");
requireContract(!/admin\s*:\s*"admin"/.test(routeMap), "Admin must not load a route module in the public beta.");
requireContract(!/href="#admin"|data-site-tab="admin"|data-site-panel="admin"/.test(html), "The public navigation must not link to the disabled Admin workflow.");

console.log("public-admin-beta-regression: direct route, markup, and handler-initialization safeguards passed");
