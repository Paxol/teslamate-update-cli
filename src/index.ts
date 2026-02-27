import { PrismaClient, ChargingProcess } from '@prisma/client';
import { endOfDay } from 'date-fns';
import inquirer from 'inquirer';

const prisma = new PrismaClient();

/**
 * Rounds a number to exactly 2 decimal places
 */
function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Parses a date string in YYYY-MM-DD format
 */
function parseDate(input: string): Date {
  const offset = new Date().getTimezoneOffset();
  const date = new Date(input + 'T00:00:00.000Z');
  if (isNaN(date.getTime())) {
    throw new Error(`Invalid date format: ${input}. Please use YYYY-MM-DD format.`);
  }
  date.setMinutes(date.getMinutes() + offset);
  return date;
}

/**
 * Main CLI function
 */
async function main() {
  const isDryRun = process.argv.includes('--dry-run');
  console.log(`\n=== Charging Process Cost Updater ${isDryRun ? '(DRY RUN)' : ''} ===\n`);

  // Step 1: Ask for start date
  const startDateAnswer = await inquirer.prompt<{ startDate: string }>([
    {
      type: 'input',
      name: 'startDate',
      message: 'Enter start date (YYYY-MM-DD):',
      validate: (input: string) => {
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(input)) {
          return 'Please enter a valid date in YYYY-MM-DD format';
        }
        const date = new Date(input + 'T00:00:00.000Z');
        if (isNaN(date.getTime())) {
          return 'Please enter a valid date';
        }
        return true;
      }
    }
  ]);

  // Step 2: Ask for end date
  const endDateAnswer = await inquirer.prompt<{ endDate: string }>([
    {
      type: 'input',
      name: 'endDate',
      message: 'Enter end date (YYYY-MM-DD):',
      validate: (input: string) => {
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(input)) {
          return 'Please enter a valid date in YYYY-MM-DD format';
        }
        const date = new Date(input + 'T00:00:00.000Z');
        if (isNaN(date.getTime())) {
          return 'Please enter a valid date';
        }
        return true;
      }
    }
  ]);

  const startDate = parseDate(startDateAnswer.startDate);
  const endDate = endOfDay(parseDate(endDateAnswer.endDate));
  
  if (startDate > endDate) {
    console.error('\nError: Start date must be before or equal to end date.\n');
    process.exit(1);
  }

  // Step 3: Get geofences from database
  console.log('\nFetching geofences...');
  const geofences = await prisma.geofence.findMany({
    orderBy: { name: 'asc' }
  });

  if (geofences.length === 0) {
    console.error('\nError: No geofences found in the database.\n');
    process.exit(1);
  }

  // Display geofences with their IDs
  console.log('\nAvailable Geofences:');
  geofences.forEach((gf, index) => {
    console.log(`  ${index + 1}. ${gf.name} (ID: ${gf.id})`);
  });

  // Step 4: Ask user to select a geofence
  const geofenceAnswer = await inquirer.prompt<{ geofenceId: string }>([
    {
      type: 'input',
      name: 'geofenceId',
      message: '\nEnter the geofence ID:',
      validate: (input: string) => {
        const id = parseInt(input, 10);
        if (isNaN(id)) {
          return 'Please enter a valid number';
        }
        if (!geofences.some(gf => gf.id === id)) {
          return 'Please enter a valid geofence ID from the list';
        }
        return true;
      }
    }
  ]);

  const geofenceId = parseInt(geofenceAnswer.geofenceId, 10);
  const selectedGeofence = geofences.find(gf => gf.id === geofenceId)!;

  console.log(`\nSelected geofence: ${selectedGeofence.name}`);

  // Step 5: Find charging processes within the date range for the selected geofence
  const chargingProcesses = await prisma.chargingProcess.findMany({
    where: {
      geofenceId: geofenceId,
      startDate: {
        gte: startDate,
        lte: endDate
      },
      chargeEnergyUsed: {
        not: null
      }
    },
    orderBy: {
      id: 'desc'
    },
    include: {
      charges: true
    }
  });

  // Also include processes that started before but ended within the range
  // const overlappingProcesses = await prisma.chargingProcess.findMany({
  //   where: {
  //     geofenceId: geofenceId,
  //     startDate: {
  //       lt: startDate
  //     },
  //     endDate: {
  //       gte: startDate,
  //       lte: endDate
  //     },
  //     chargeEnergyUsed: {
  //       not: null
  //     }
  //   },
  //   include: {
  //     charges: true
  //   }
  // });

  // Combine and deduplicate
  const allProcesses = [...chargingProcesses];
  // for (const proc of overlappingProcesses) {
  //   if (!allProcesses.some(p => p.id === proc.id)) {
  //     allProcesses.push(proc);
  //   }
  // }

  if (allProcesses.length === 0) {
    console.log('\nNo charging processes found for the selected criteria.\n');
    process.exit(0);
  }

  // Calculate total charge energy used
  let totalChargeEnergyUsed = 0;
  for (const process of allProcesses) {
    if (process.chargeEnergyUsed) {
      totalChargeEnergyUsed += Number(process.chargeEnergyUsed);
    }
  }

  console.log(`\nFound ${allProcesses.length} charging process(es)`);
  console.log(`Total Charge Energy Used: ${totalChargeEnergyUsed} kWh`);

  if (totalChargeEnergyUsed === 0) {
    console.log('\nNo charge energy used found. Cannot calculate proportional costs.\n');
    process.exit(1);
  }

  // Step 6: Ask for total cost
  const costAnswer = await inquirer.prompt<{ totalCost: string }>([
    {
      type: 'input',
      name: 'totalCost',
      message: '\nEnter the total cost for this period:',
      validate: (input: string) => {
        if (input.includes(',')) {
          return 'Please use a dot (.) as decimal separator';
        }
        const cost = parseFloat(input);
        if (isNaN(cost)) {
          return 'Please enter a valid number';
        }
        if (cost < 0) {
          return 'Cost cannot be negative';
        }
        return true;
      }
    }
  ]);

  const totalCost = parseFloat(costAnswer.totalCost);

  console.log(`\nTotal cost entered: $${totalCost.toFixed(2)}`);
  console.log(`${isDryRun ? 'Simulating' : 'Updating'} costs proportionally based on ChargeEnergyUsed...\n`);

  // Step 7: Update each charging process proportionally
  let updatedCount = 0;
  let updatedTotalCost = 0;
  const updatePromises: Promise<ChargingProcess>[] = [];

  for (const process of allProcesses) {
    const chargeEnergyUsed = process.chargeEnergyUsed ? Number(process.chargeEnergyUsed) : 0;

    if (chargeEnergyUsed > 0) {
      // Calculate proportional cost
      const proportion = chargeEnergyUsed / totalChargeEnergyUsed;
      const proportionalCost = roundToTwoDecimals(totalCost * proportion);

      updatedTotalCost += proportionalCost;

      if (!isDryRun) {
        updatePromises.push(
          prisma.chargingProcess.update({
            where: { id: process.id },
            data: { cost: proportionalCost }
          })
        );
      }

      console.log(`  ${process.startDate.toLocaleString()}: ${proportionalCost.toFixed(2)} (${chargeEnergyUsed} kWh, ${(proportion * 100).toFixed(2)}%)`);
      updatedCount++;
    }
  }

  if (!isDryRun) {
    await Promise.all(updatePromises);
  }

  console.log(`\n${isDryRun ? '✓ Simulation completed' : '✓ Successfully updated'} ${updatedCount} charging process(es)\nNew total cost is ${updatedTotalCost.toFixed(2)}`);

  // Ask if user wants to update another range
  const continueAnswer = await inquirer.prompt<{ continue: string }>([
    {
      type: 'list',
      name: 'continue',
      message: 'Do you want to update another range?',
      choices: ['Yes', 'No'],
      default: 'No'
    }
  ]);

  if (continueAnswer.continue === 'Yes') {
    await main();
  } else {
    console.log('Goodbye!\n');
  }
}

// Run the CLI
main()
  .catch((error) => {
    console.error('\nError:', error.message);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
