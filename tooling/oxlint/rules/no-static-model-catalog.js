// Fork rule (Project Agent fork): a plugin's built-in model list is written when the app is
// built and goes stale as soon as a provider ships a model. Renderer code reads model lists
// through `core/features/conversations/api/browser/provider-models.ts`, which prefers what the
// provider itself reported. See agents/integrations/project-agent/README.md.

function isCapabilities(node) {
  if (!node) return false;
  if (node.type === 'Identifier') return node.name === 'capabilities';
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.property.name === 'capabilities'
  );
}

function isModelsKey(property) {
  return (
    property.type === 'Property' &&
    !property.computed &&
    property.key.type === 'Identifier' &&
    property.key.name === 'models'
  );
}

export const noStaticModelCatalogRule = {
  meta: {
    type: 'problem',
    messages: {
      staticModels:
        "An agent's built-in model list goes stale when the provider ships a model. Use useChatModels (or useTerminalModels for CLI flag values) from conversations/api/browser/provider-models.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (
          !node.computed &&
          node.property.type === 'Identifier' &&
          node.property.name === 'models' &&
          isCapabilities(node.object)
        ) {
          context.report({ node, messageId: 'staticModels' });
        }
      },
      VariableDeclarator(node) {
        if (
          node.id.type === 'ObjectPattern' &&
          isCapabilities(node.init) &&
          node.id.properties.some(isModelsKey)
        ) {
          context.report({ node, messageId: 'staticModels' });
        }
      },
    };
  },
};
