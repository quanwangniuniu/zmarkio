import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DecisionOptionsSection from "@/components/decisions/detail/decisionform/DecisionOptionsSection";

const options = [
  { id: 42, text: "First", isSelected: true, order: 0 },
  { text: "Second", isSelected: false, order: 1 },
];

function setup(value = options, editable = true) {
  const onSave = jest.fn();
  const user = userEvent.setup();
  render(<DecisionOptionsSection value={value} editable={editable} onSave={onSave} />);
  return { user, onSave };
}

it("adds unsaved options and keeps the field anchor across empty states", async () => {
  const { user, onSave } = setup([]);
  expect(screen.getByText("No options yet.")).toHaveAttribute("id", "decision-field-options");
  const add = screen.getByRole("button", { name: "Add option" });
  await user.click(add);
  await user.click(add);
  expect(screen.getByRole("radiogroup")).toHaveAttribute("id", "decision-field-options");
  expect(screen.queryByRole("radio", { checked: true })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "Option 2" }));
  expect(onSave).toHaveBeenLastCalledWith([
    { text: "", isSelected: false, order: 0 },
    { text: "", isSelected: true, order: 1 },
  ]);
});

it("reindexes after deletion without automatically selecting another option", async () => {
  const { user, onSave } = setup();
  await user.click(screen.getAllByRole("button", { name: "Delete option" })[0]);
  expect(onSave).toHaveBeenCalledWith([{ ...options[1], order: 0 }]);
  expect(screen.getByRole("radio")).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Delete option" }));
  expect(screen.getByText("No options yet.")).toBeInTheDocument();
});

it("saves changed text on blur and retains it when switching selection", async () => {
  const { user, onSave } = setup();
  const input = screen.getByRole("textbox", { name: "Option 1" });
  await user.click(input);
  await user.tab();
  expect(onSave).not.toHaveBeenCalled();
  await user.type(input, "!{ArrowLeft}");
  expect(onSave).not.toHaveBeenCalled();
  const second = screen.getByRole("radio", { name: "Second" });
  await user.click(second);
  const edited = { ...options[0], text: "First!" };
  expect(onSave).toHaveBeenNthCalledWith(1, [edited, options[1]]);
  expect(onSave).toHaveBeenNthCalledWith(2, [
    { ...edited, isSelected: false },
    { ...options[1], isSelected: true },
  ]);
  await user.click(second);
  expect(onSave).toHaveBeenCalledTimes(3);
});

it("allows keyboard selection", async () => {
  const { user, onSave } = setup();
  await user.tab();
  await user.keyboard("{ArrowDown>}");
  await waitFor(() => expect(screen.getByRole("radio", { name: "Second" })).toBeChecked());
  await user.keyboard("{/ArrowDown}");
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("displays the selection without allowing edits in read-only mode", async () => {
  const { user, onSave } = setup(options, false);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.getByRole("radio", { name: "First" })).toBeChecked();
  for (const radio of screen.getAllByRole("radio")) {
    expect(radio).toBeDisabled();
    await user.click(radio);
  }
  expect(onSave).not.toHaveBeenCalled();
});

it("keeps long single-line text intact and saves only on blur, not Enter", async () => {
  const user = userEvent.setup();
  const onSave = jest.fn();
  const submit = jest.fn((event: React.FormEvent) => event.preventDefault());
  render(
    <form onSubmit={submit}>
      <DecisionOptionsSection value={[options[0]]} editable onSave={onSave} />
      <button type="submit">Submit</button>
    </form>,
  );
  const input = screen.getByRole("textbox");
  expect(input).toHaveAttribute("type", "text");
  const text = "Long option ".repeat(40);
  await user.clear(input);
  await user.paste(text);
  await user.keyboard("{Enter}");
  expect(input).toHaveValue(text);
  expect(submit).not.toHaveBeenCalled();
  expect(onSave).not.toHaveBeenCalled();
  await user.tab();
  expect(onSave).toHaveBeenCalledWith([{ ...options[0], text }]);
});

it("preserves line breaks when editing an existing multiline option", async () => {
  const option = { ...options[0], text: "First\nDetails" };
  const { user, onSave } = setup([option]);
  const editor = screen.getByRole("textbox");
  expect(editor).toHaveValue(option.text);
  await user.type(editor, "!");
  await user.tab();
  expect(onSave).toHaveBeenCalledWith([{ ...option, text: "First\nDetails!" }]);
});
