// A radio group for the "exit" checks (#269): a take that checks B, scrubbed back to
// its start, has to show A checked again. Uncontrolled, so the browser alone unchecks A.
export function RadioChoice() {
  return (
    <fieldset className="radio-choice" data-radio-choice>
      <legend>Plan</legend>
      <label>
        <input type="radio" name="plan" value="a" defaultChecked /> A
      </label>
      <label>
        <input type="radio" name="plan" value="b" /> B
      </label>
    </fieldset>
  );
}
