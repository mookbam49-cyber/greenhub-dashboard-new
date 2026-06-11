let allDepartments = [];

async function loadDashboard() {
  const response = await fetch("/api/dashboard");
  const data = await response.json();

  const totalEmployees = document.getElementById("totalEmployees");
  const totalJoined = document.getElementById("totalJoined");
  const participationRate = document.getElementById("participationRate");
  const recycleWeight = document.getElementById("recycleWeight");

  if (totalEmployees) totalEmployees.textContent = data.totalEmployees.toLocaleString() + " คน";
  if (totalJoined) totalJoined.textContent = data.totalJoined.toLocaleString() + " คน";
  if (participationRate) participationRate.textContent = data.participationRate + "%";
  if (recycleWeight) recycleWeight.textContent = Number(data.recycleWeight).toLocaleString() + " kg";

  if (document.getElementById("kpiChart") && document.getElementById("joinChart")) {
    renderDashboardCharts(data);
  }
}

function renderDashboardCharts(data) {
  const departments = data.departments || [];

  new Chart(document.getElementById("kpiChart"), {
    type: "bar",
    data: {
      labels: departments.map((item) => item.department),
      datasets: [
        {
          label: "KPI",
          data: departments.map((item) => item.kpi)
        },
        {
          label: "% เข้าร่วม",
          data: departments.map((item) => item.percent)
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          beginAtZero: true
        }
      }
    }
  });

  new Chart(document.getElementById("joinChart"), {
    type: "doughnut",
    data: {
      labels: ["เข้าร่วม", "ยังไม่เข้าร่วม"],
      datasets: [{
        data: [data.totalJoined, data.totalNotJoined]
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false
    }
  });
}

loadDashboard();
