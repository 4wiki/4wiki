// Small builders shared by every panel modal.
const { CheckboxGroupBuilder, CheckboxGroupOptionBuilder, FileUploadBuilder, TextInputBuilder, TextInputStyle } = require("discord.js");

const MAX_CHECKBOX_OPTIONS = 10;
const MAX_CHANNEL_SELECT_VALUES = 25;

function textInput({ id, value, style = TextInputStyle.Short, required = false, placeholder }) {
    const input = new TextInputBuilder()
        .setCustomId(id)
        .setStyle(style)
        .setRequired(required);
    if (value) input.setValue(String(value).slice(0, 4000));
    if (placeholder) input.setPlaceholder(placeholder);
    return input;
}

function fileUpload({ id, maxValues = 1 }) {
    return new FileUploadBuilder()
        .setCustomId(id)
        .setMinValues(0)
        .setMaxValues(maxValues)
        .setRequired(false);
}

function checkboxGroup({ id, options }) {
    return new CheckboxGroupBuilder()
        .setCustomId(id)
        // every option can be chosen (and none).
        .setMinValues(0)
        .setMaxValues(Math.max(1, options.length))
        .setRequired(false)
        .addOptions(
            options.map(option => {
                const builder = new CheckboxGroupOptionBuilder()
                    .setLabel(String(option.label).slice(0, 100))
                    .setValue(option.value)
                    .setDefault(Boolean(option.default));
                if (option.description) builder.setDescription(String(option.description).slice(0, 100));
                return builder;
            })
        );
}

module.exports = {
    MAX_CHECKBOX_OPTIONS,
    MAX_CHANNEL_SELECT_VALUES,
    textInput,
    fileUpload,
    checkboxGroup
};
