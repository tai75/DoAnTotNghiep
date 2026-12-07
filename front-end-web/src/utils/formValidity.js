export function validationMessage(field, requiredMessage = 'Vui lòng điền thông tin này.') {
  if (field.validity.valueMissing) return requiredMessage
  if (field.validity.typeMismatch && field.type === 'email') return 'Vui lòng nhập địa chỉ email hợp lệ.'
  if (field.validity.tooShort) return `Vui lòng nhập ít nhất ${field.minLength} ký tự.`
  if (field.validity.tooLong) return `Vui lòng nhập tối đa ${field.maxLength} ký tự.`
  return field.validity.valid ? '' : 'Vui lòng kiểm tra thông tin này.'
}

export function validateForm(form, requiredMessages = {}) {
  const errors = {}
  let firstInvalid = null
  for (const field of form.elements) {
    if (!field.name || field.disabled || field.validity.valid) continue
    errors[field.name] = validationMessage(field, requiredMessages[field.name])
    firstInvalid ||= field
  }
  firstInvalid?.focus()
  return errors
}
