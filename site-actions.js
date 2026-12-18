// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
//
// The operations wrap the page's own functions (js/app.js, exported as `page`), so the
// assistant and the page's buttons share one set of rules.
import { page } from './js/app.js';

/**
 * Describes the site's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.loadScenarioAction());
  }

  /**
   * The read action: the page's data and current state.
   */
  static readStateAction() {
    return {
      name: 'get_shield_state',
      description:
        'Read this page\'s current state: the three built-in sample scenarios (id, title, subtitle, documentLength), which sample is loaded, the document text currently in the input box (documentLength and the first 1200 characters as documentPreview), whether a screening run is in progress, and a summary of the last screening report (verdict, risk score, number of surviving findings, engine, summary text) if one has been run. Call it before answering anything about the loaded document or the last report, and again in each turn that needs it: the visitor can change the page directly.',
      effect: 'read',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: SiteActions.readState,
    };
  }

  /**
   * Return a fresh copy of the page state.
   */
  static readState() {
    return page.getState();
  }

  /**
   * The write action: load a built-in sample document into the page's input box.
   */
  static loadScenarioAction() {
    return {
      name: 'load_sample_scenario',
      description:
        'Load one of the three built-in sample documents into the document box on this page, exactly as the visitor clicking that sample chip does. Reversible: the visitor can paste another document or choose another sample. It does not run the screening. Call it only when the visitor asks to load or switch to a sample. Returns ok true with the loaded scenario id and document length, or ok false with a reason (unknown id, or a run is in progress).',
      effect: 'write',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['scenario_id'],
        properties: {
          scenario_id: {
            type: 'string',
            enum: ['saas-contract', 'investment-note', 'consent-form'],
            description: 'Scenario id from website_get_shield_state, e.g. saas-contract (SaaS contract with a hidden auto-renewal), investment-note (investment note promising guaranteed returns) or consent-form (consent form with excessive data sharing).',
          },
        },
      },
      execute: SiteActions.loadScenario,
    };
  }

  /**
   * Load a sample through the page's own function.
   */
  static loadScenario(args) {
    return page.loadSampleScenario(args.scenario_id);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
