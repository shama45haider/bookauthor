// Appointment request form on /book/: shows the open days and sends the request.
(function () {
  var form = document.getElementById('booking-form');
  if (!form) return;
  var grid = document.getElementById('date-grid');
  var errorEl = document.getElementById('bk-error');
  var done = document.getElementById('booking-done');
  var button = form.querySelector('button[type="submit"]');

  var label = function (iso, opts) {
    return new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', Object.assign({ timeZone: 'UTC' }, opts));
  };

  var showDates = function (dates) {
    if (!dates.length) {
      grid.innerHTML = '<p class="form-hint">There are no open days this week. Please check back soon.</p>';
      return;
    }
    grid.innerHTML = dates.map(function (iso, i) {
      return '<label class="date-opt">' +
        '<input type="radio" name="date" value="' + iso + '"' + (i === 0 ? ' required' : '') + '>' +
        '<span class="date-wk">' + label(iso, { weekday: 'short' }) + '</span>' +
        '<span class="date-day">' + label(iso, { day: 'numeric' }) + '</span>' +
        '<span class="date-mo">' + label(iso, { month: 'short' }) + '</span>' +
        '</label>';
    }).join('');
  };

  fetch('/api/availability')
    .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
    .then(function (d) { showDates(d.dates || []); })
    .catch(function () {
      grid.innerHTML = '<p class="form-hint">Online booking is not available right now. Please try again a little later.</p>';
    });

  var fail = function (msg, field) {
    errorEl.textContent = msg;
    if (field) field.focus();
  };

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    errorEl.textContent = '';
    var picked = form.querySelector('input[name="date"]:checked');
    var name = form.elements.name;
    var email = form.elements.email;
    var phone = form.elements.phone;
    if (!picked) return fail('Please choose a day.', form.querySelector('input[name="date"]'));
    if (name.value.trim().length < 2) return fail('Please enter your name.', name);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.value.trim())) return fail('Please enter a valid email address.', email);
    if (phone.value.replace(/\D/g, '').length < 7) return fail('Please enter a phone number we can reach you on.', phone);

    button.disabled = true;
    var original = button.textContent;
    button.textContent = 'Sending…';
    fetch('/api/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: picked.value,
        name: name.value,
        email: email.value,
        phone: phone.value,
        message: form.elements.message.value,
        website: form.elements.website.value,
      }),
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          if (!r.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
        });
      })
      .then(function () {
        form.hidden = true;
        done.hidden = false;
        done.focus();
      })
      .catch(function (err) {
        fail(err.message && err.message !== 'Failed to fetch' ? err.message : 'We could not send your request. Please check your connection and try again.');
      })
      .then(function () {
        button.disabled = false;
        button.textContent = original;
      });
  });
})();
